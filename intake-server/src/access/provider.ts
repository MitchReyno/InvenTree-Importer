import * as oidc from 'openid-client'
import { readCurrentUser, readRoles, type RoleMap } from '#/execution/server-identity.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import { clock, timeoutSignal } from '#/time/clock.ts'
import type { SessionTokens } from './keys.ts'

/**
 * Who the user is and which roles they have. InvenTree 1.5.0 doesn't limit a token to its scopes
 * (GHSA-m4r7-7rrj-gfm2), so asking for more would add nothing but a longer consent page.
 */
const SCOPE = 'openid g:read'
const SIGNING_ALGORITHM = 'RS256'

/** One discovery, token exchange, revocation or identity read, in seconds. */
const REQUEST_TIMEOUT_S = 8
/** A refresh spends its token, so it is given longer to answer than anything waits for it. */
const REFRESH_TIMEOUT_S = 30

/** New tokens, with when the access token stops working. */
export interface IssuedTokens extends SessionTokens {
  expiresAt: Date
}

export type RefreshOutcome =
  | { kind: 'refreshed'; tokens: IssuedTokens }
  /** InvenTree refused the refresh token. */
  | { kind: 'refused' }
  /** The request never reached InvenTree, or was refused before it read the token. */
  | { kind: 'unspent'; reason: string }
  /** Sent, with no usable answer: the token may be spent. */
  | { kind: 'unknown' }

/** What InvenTree said when asked for a token's roles. */
export type RolesAnswer =
  | { kind: 'roles'; roles: RoleMap }
  /** The token no longer works. */
  | { kind: 'rejected' }
  /** It answered, but not with the user's roles. */
  | { kind: 'unusable' }
  | { kind: 'unreachable' }

/** A gateway in front of InvenTree answering that InvenTree is away. */
const AWAY: ReadonlySet<number> = new Set([502, 503, 504])

function refusalOf(status: number) {
  if (status === 401) {
    return 'rejected'
  }
  return AWAY.has(status) ? 'unreachable' : 'unusable'
}

/** One sign-in's own values, kept from the request until its callback. */
export interface LoginSecrets {
  state: string
  nonce: string
  verifier: string
}

/** Why InvenTree couldn't be used. The library's error stays out: it can quote a response body. */
export class ProviderError extends IntakeError {
  readonly code: 'provider_unreachable' | 'provider_refused'

  constructor(code: 'provider_unreachable' | 'provider_refused', reason: string) {
    super(code, { context: { reason } })
    this.code = code
  }
}

/** Failures to connect, before any byte of a request was sent. */
const NOT_SENT: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
])
/** These can also end an open connection, so they count only while connecting. */
const UNREACHABLE: ReadonlySet<string> = new Set(['EHOSTUNREACH', 'ENETUNREACH'])

function causesOf(error: unknown): Error[] {
  const causes: Error[] = []
  let current = error
  // An error's chain of causes is short; the bound is for one that loops.
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    causes.push(current)
    current = current.cause
  }
  return causes
}

const codeOf = (error: Error) =>
  'code' in error && typeof error.code === 'string' ? error.code : undefined

const codesOf = (error: unknown) => causesOf(error).flatMap((cause) => codeOf(cause) ?? [])

function neverSent(error: unknown) {
  return causesOf(error).some((cause) => {
    const code = codeOf(cause) ?? ''
    // Node joins the failures of several addresses in an AggregateError, only while connecting.
    const connecting =
      cause instanceof AggregateError || ('syscall' in cause && cause.syscall === 'connect')
    return NOT_SENT.has(code) || (connecting && UNREACHABLE.has(code))
  })
}

/** A fixed library or system code for the log, never a message. */
function reasonOf(error: unknown) {
  return codesOf(error)[0] ?? (error instanceof Error ? error.name : 'unknown')
}

/** An OAuth error InvenTree answered with, such as `invalid_grant`. */
const isRefusal = (error: unknown) =>
  error instanceof oidc.ResponseBodyError && error.status >= 400 && error.status < 500

/** InvenTree refused this app's own ID or secret, which it checks before it reads any token. */
const isClientRefusal = (error: unknown) =>
  error instanceof oidc.WWWAuthenticateChallengeError &&
  error.cause.some(({ parameters }) => parameters.error === 'invalid_client')

function wrapped(error: unknown) {
  if (error instanceof ProviderError) {
    return error
  }
  const answered =
    isRefusal(error) ||
    isClientRefusal(error) ||
    error instanceof oidc.AuthorizationResponseError ||
    codesOf(error).some((code) => code.startsWith('OAUTH_JWT') || code === 'OAUTH_INVALID_RESPONSE')
  return new ProviderError(answered ? 'provider_refused' : 'provider_unreachable', reasonOf(error))
}

/** The configured InvenTree's OpenID Connect provider. Nothing here reads the database. */
export function identityProvider(settings: {
  issuer: string
  clientId: string
  clientSecret: string
}) {
  const issuer = new URL(settings.issuer)
  let discovered: Promise<oidc.ServerMetadata> | undefined

  const configured = (config: oidc.Configuration, timeout: number) => {
    config.timeout = timeout
    if (issuer.protocol === 'http:') {
      oidc.allowInsecureRequests(config)
    }
    return config
  }

  async function discover() {
    const config = await oidc.discovery(issuer, settings.clientId, undefined, undefined, {
      timeout: REQUEST_TIMEOUT_S,
      execute: issuer.protocol === 'http:' ? [oidc.allowInsecureRequests] : [],
    })
    const { supportsPKCE: _, ...advertised } = config.serverMetadata()
    const metadata: oidc.ServerMetadata = {
      ...advertised,
      // django-oauth-toolkit serves this (`base_urlpatterns` in its urls.py) but doesn't name it.
      revocation_endpoint:
        advertised.revocation_endpoint ?? `${issuer.href.replace(/\/$/, '')}/revoke_token/`,
    }
    // Tokens, codes and the client secret go nowhere but the issuer's own server.
    const endpoints = [
      metadata.authorization_endpoint,
      metadata.token_endpoint,
      metadata.revocation_endpoint,
      metadata.jwks_uri,
    ]
    if (!endpoints.every((url) => url && new URL(url).origin === issuer.origin)) {
      throw new ProviderError('provider_refused', 'endpoint_elsewhere')
    }
    return metadata
  }

  /** Discovered once; a failure is tried again on the next use. */
  async function client(timeout = REQUEST_TIMEOUT_S) {
    discovered ??= discover()
    let metadata: oidc.ServerMetadata
    try {
      metadata = await discovered
    } catch (error) {
      discovered = undefined
      throw wrapped(error)
    }
    const config = new oidc.Configuration(
      metadata,
      settings.clientId,
      { id_token_signed_response_alg: SIGNING_ALGORITHM },
      oidc.ClientSecretPost(settings.clientSecret),
    )
    return configured(config, timeout)
  }

  function issued(answer: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers) {
    const accessToken = registerSecret(answer.access_token, 'access token')
    if (!answer.refresh_token) {
      throw new ProviderError('provider_refused', 'no_refresh_token')
    }
    const refreshToken = registerSecret(answer.refresh_token, 'refresh token')
    const lifetimeMs = (answer.expiresIn() ?? 0) * 1000
    return { accessToken, refreshToken, expiresAt: new Date(clock.epochMs() + lifetimeMs) }
  }

  return {
    async authorizationUrl(login: LoginSecrets, redirectUri: string) {
      return oidc.buildAuthorizationUrl(await client(), {
        redirect_uri: redirectUri,
        scope: SCOPE,
        state: login.state,
        nonce: login.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(login.verifier),
        code_challenge_method: 'S256',
      }).href
    },

    /**
     * Redeems the code in a callback address, checking its state and the ID token's nonce, issuer,
     * audience and signature. The address without its query must be the one InvenTree was given.
     */
    async exchange(callback: URL, login: LoginSecrets, limit: AbortSignal) {
      const config = await client()
      // Without this the library trusts the TLS connection instead of the ID token's signature.
      oidc.enableNonRepudiationChecks(config)
      config[oidc.customFetch] = (url, { signal, ...options }) =>
        fetch(url, {
          ...options,
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        } as RequestInit)
      let answer: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>
      try {
        answer = await oidc.authorizationCodeGrant(config, callback, {
          expectedState: login.state,
          expectedNonce: login.nonce,
          pkceCodeVerifier: login.verifier,
          idTokenExpected: true,
        })
      } catch (error) {
        throw wrapped(error)
      }
      const tokens = issued(answer)
      return { tokens, subject: answer.claims()!.sub }
    },

    /** Who InvenTree says the token belongs to, which the ID token alone doesn't prove. */
    async userId(accessToken: string, limit?: AbortSignal) {
      const { signal, cancel } = timeoutSignal(REQUEST_TIMEOUT_S * 1000, { signal: limit })

      const currentUser = () =>
        fetch(new URL('/api/user/me/', issuer), {
          headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
          redirect: 'manual',
          signal,
        })

      try {
        // The binding names a target for the inventory transport, which this read doesn't use.
        const user = await readCurrentUser({ currentUser }, { targetId: '', contextId: '' })
        return user.userId
      } catch (error) {
        throw new ProviderError('provider_unreachable', reasonOf(error))
      } finally {
        cancel()
      }
    },

    /** The user's roles. A failure to connect, or `limit` running out, is `unreachable`. */
    async roles(accessToken: string, limit: AbortSignal): Promise<RolesAnswer> {
      let reply: Response
      try {
        reply = await fetch(new URL('/api/user/me/roles/', issuer), {
          headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
          redirect: 'manual',
          signal: limit,
        })
      } catch {
        return { kind: 'unreachable' }
      }
      if (reply.status !== 200) {
        // The status decides: an error page can be too large to read, or cut off.
        await reply.body?.cancel().catch(() => undefined)
        return { kind: refusalOf(reply.status) }
      }
      try {
        const reads = { currentUserRoles: async () => reply }
        return { kind: 'roles', roles: await readRoles(reads, { targetId: '', contextId: '' }) }
      } catch {
        return { kind: limit.aborted ? 'unreachable' : 'unusable' }
      }
    },

    /**
     * Finds the provider first, so a refresh isn't marked as sent when it can't be. Sending makes
     * one request and no other, so a failure to connect proves the token wasn't sent. Checking the
     * new ID token's signature would add a second, for its keys, and nothing reads that ID token.
     */
    async prepareRefresh() {
      const config = await client(REFRESH_TIMEOUT_S)

      return async (refreshToken: string): Promise<RefreshOutcome> => {
        try {
          return {
            kind: 'refreshed',
            tokens: issued(await oidc.refreshTokenGrant(config, refreshToken)),
          }
        } catch (error) {
          // Any other error may come from something in front of InvenTree, such as a rate limit.
          if (isRefusal(error) && (error as oidc.ResponseBodyError).error === 'invalid_grant') {
            return { kind: 'refused' }
          }
          if (isClientRefusal(error)) {
            return { kind: 'unspent', reason: 'client_refused' }
          }
          return neverSent(error)
            ? { kind: 'unspent', reason: reasonOf(error) }
            : { kind: 'unknown' }
        }
      }
    },

    /** Ends a refresh token, and with it the access token made alongside it. */
    async revoke(refreshToken: string) {
      const config = await client()
      try {
        await oidc.tokenRevocation(config, refreshToken, { token_type_hint: 'refresh_token' })
      } catch (error) {
        throw wrapped(error)
      }
    },
  }
}

export type IdentityProvider = ReturnType<typeof identityProvider>
