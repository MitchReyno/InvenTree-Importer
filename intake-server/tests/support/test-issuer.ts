import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * A loopback stand-in for InvenTree 1.5.0's OpenID Connect provider, which is django-oauth-toolkit
 * (DOT) 3.4.0 on oauthlib 3.3.1. Each behaviour below names where the real one has it; those marked
 * "checked" are also proved by `pnpm dev:inventree check-sign-in`. It can't prove InvenTree itself.
 */
export const TEST_CLIENT = { id: 'bench-intake-test', secret: 'test-client-secret-0123456789' }
/** InvenTree's `OAUTH2_PROVIDER` leaves DOT's default, 36000 seconds (checked). */
const ACCESS_TOKEN_SECONDS = 36_000
const KEY_ID = 'test-key'

interface Grant {
  userId: number
  redirectUri: string
  challenge: string
  nonce: string | null
}

interface Pair {
  userId: number
  access: string
  refresh: string
}

type Claims = Record<string, unknown>

const opaque = () => randomBytes(24).toString('base64url')
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

function send(res: ServerResponse, status: number, body?: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

async function form(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(chunk as Buffer)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

export async function testIssuer(options: { redirectUris: readonly string[] }) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const codes = new Map<string, Grant>()
  const pairs: Pair[] = []
  /** Every secret handed out, so a test can look for one where it shouldn't be. */
  const secrets: string[] = []
  const requests: { path: string; form?: URLSearchParams }[] = []

  const faults: {
    /** Changes the ID token before it is signed. */
    claims?: ((claims: Claims) => Claims) | undefined
    /** Signs with a key the issuer doesn't publish. */
    signingKey?: KeyObject | undefined
    /** Changes the discovery document. */
    discovery?: (document: Claims) => Claims
    /** Runs before a request is answered; returning true means it answered. */
    intercept?: (path: string, res: ServerResponse) => Promise<boolean | void> | boolean | void
    /** What `/api/user/me/` reports instead of the token's own user. */
    reportedUser?: number
    /** Users with no roles at all. */
    withoutRoles?: readonly number[]
  } = {}

  const everything = ['view', 'add', 'change', 'delete']
  /** Every user's roles; a test removes what it needs to. */
  const roles: Record<string, string[] | null> = {
    part: everything,
    part_category: everything,
    stock: everything,
    stock_location: everything,
    purchase_order: everything,
  }

  const secret = () => {
    const value = opaque()
    secrets.push(value)
    return value
  }

  function idToken(userId: number, nonce: string | null) {
    const now = Math.floor(Date.now() / 1000)
    // DOT's `get_id_token_dictionary` and oauthlib's `finalize_id_token`; `sub` is the user's
    // primary key as text (checked).
    const claims: Claims = {
      iss: issuer,
      aud: TEST_CLIENT.id,
      sub: String(userId),
      iat: now,
      exp: now + ACCESS_TOKEN_SECONDS,
      ...(nonce === null ? {} : { nonce }),
    }
    const body = `${encoded({ alg: 'RS256', typ: 'JWT', kid: KEY_ID })}.${encoded(
      faults.claims?.(claims) ?? claims,
    )}`
    const key = faults.signingKey ?? privateKey
    return `${body}.${sign('sha256', Buffer.from(body), key).toString('base64url')}`
  }

  function issue(userId: number, nonce: string | null) {
    const pair = { userId, access: secret(), refresh: secret() }
    pairs.push(pair)
    return {
      access_token: pair.access,
      refresh_token: pair.refresh,
      expires_in: ACCESS_TOKEN_SECONDS,
      token_type: 'Bearer',
      scope: 'openid g:read',
      id_token: idToken(userId, nonce),
    }
  }

  function redeem(res: ServerResponse, body: URLSearchParams) {
    const grant = codes.get(body.get('code') ?? '')
    const challenge = createHash('sha256')
      .update(body.get('code_verifier') ?? '')
      .digest('base64url')
    // A used code, a wrong verifier and another redirect address are all `invalid_grant` (checked).
    if (!grant || grant.challenge !== challenge || grant.redirectUri !== body.get('redirect_uri')) {
      return send(res, 400, { error: 'invalid_grant' })
    }
    codes.delete(body.get('code')!)
    return send(res, 200, issue(grant.userId, grant.nonce))
  }

  function refresh(res: ServerResponse, body: URLSearchParams) {
    const index = pairs.findIndex((pair) => pair.refresh === body.get('refresh_token'))
    // DOT rotates by default with no grace period: the old pair stops working at once (checked).
    if (index < 0) {
      return send(res, 400, { error: 'invalid_grant' })
    }
    const [spent] = pairs.splice(index, 1)
    return send(res, 200, issue(spent!.userId, null))
  }

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const { pathname } = new URL(req.url!, issuer)
    const body = req.method === 'POST' ? await form(req) : undefined
    requests.push({ path: pathname, form: body })
    if (await faults.intercept?.(pathname, res)) {
      return
    }
    if (pathname === '/o/.well-known/openid-configuration') {
      // DOT's `ConnectDiscoveryInfoView`, which doesn't name the revocation endpoint (checked).
      const document: Claims = {
        issuer,
        authorization_endpoint: `${issuer}/authorize/`,
        token_endpoint: `${issuer}/token/`,
        jwks_uri: `${issuer}/.well-known/jwks.json`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256', 'HS256'],
        code_challenge_methods_supported: ['plain', 'S256'],
      }
      return send(res, 200, faults.discovery?.(document) ?? document)
    }
    if (pathname === '/o/.well-known/jwks.json') {
      const key = publicKey.export({ format: 'jwk' })
      return send(res, 200, { keys: [{ ...key, alg: 'RS256', use: 'sig', kid: KEY_ID }] })
    }
    if (pathname === '/api/user/me/') {
      const token = req.headers.authorization?.replace(/^Bearer /, '')
      const pair = pairs.find((candidate) => candidate.access === token)
      if (!pair) {
        return send(res, 401, { detail: 'Authentication credentials were not provided.' })
      }
      const pk = faults.reportedUser ?? pair.userId
      return send(res, 200, { pk, username: `user-${pk}` })
    }
    if (pathname === '/api/user/me/roles/') {
      // InvenTree's `RoleDetails`: 401 for a token that no longer works, else every ruleset.
      const token = req.headers.authorization?.replace(/^Bearer /, '')
      const pair = pairs.find((candidate) => candidate.access === token)
      if (!pair) {
        return send(res, 401, { detail: 'Authentication credentials were not provided.' })
      }
      // A ruleset the user holds nothing in is null, as for a user in no group.
      const none = Object.fromEntries(Object.keys(roles).map((ruleset) => [ruleset, null]))
      const held = faults.withoutRoles?.includes(pair.userId) ? none : roles
      return send(res, 200, { roles: held, permissions: {}, is_staff: false, is_superuser: false })
    }
    // DOT accepts the client's ID and secret in the form (`authenticate_client`).
    if (
      body?.get('client_id') !== TEST_CLIENT.id ||
      body.get('client_secret') !== TEST_CLIENT.secret
    ) {
      // oauthlib's `OAuth2Error.headers` adds this challenge to every 401.
      res.setHeader('www-authenticate', 'Bearer error="invalid_client"')
      return send(res, 401, { error: 'invalid_client' })
    }
    if (pathname === '/o/token/') {
      return body.get('grant_type') === 'refresh_token' ? refresh(res, body) : redeem(res, body)
    }
    if (pathname === '/o/revoke_token/') {
      // Revoking a refresh token also ends its access token; the answer is 200 either way (checked).
      const index = pairs.findIndex((pair) => pair.refresh === body.get('token'))
      if (index >= 0) {
        pairs.splice(index, 1)
      }
      return send(res, 200)
    }
    return send(res, 404)
  }

  const server = createServer((req, res) => {
    answer(req, res).catch(() => res.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const origin = `http://127.0.0.1:${port}`
  const issuer = `${origin}/o`

  return {
    origin,
    issuer,
    faults,
    requests,
    secrets,
    roles,
    /** Pairs still usable. */
    pairs,
    /** A browser signed in to InvenTree as `userId` opens the address and agrees. */
    approve(address: string, userId: number) {
      const asked = new URL(address).searchParams
      const redirectUri = asked.get('redirect_uri')!
      // An unregistered address is refused with a page, never redirected to (checked).
      if (
        asked.get('client_id') !== TEST_CLIENT.id ||
        !options.redirectUris.includes(redirectUri) ||
        asked.get('code_challenge_method') !== 'S256'
      ) {
        throw new Error('test_issuer_refused_request')
      }
      const code = secret()
      codes.set(code, {
        userId,
        redirectUri,
        challenge: asked.get('code_challenge')!,
        nonce: asked.get('nonce'),
      })
      const callback = new URL(redirectUri)
      callback.searchParams.set('code', code)
      callback.searchParams.set('state', asked.get('state')!)
      return callback
    },
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

export type TestIssuer = Awaited<ReturnType<typeof testIssuer>>
