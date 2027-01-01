import { inventreeSupported, type InventreeVersion } from '@invimport/contracts'
import { missingRoles, neededRoles, WRITE_ROLES, type Role } from '#/access/manifest.ts'
import { ProviderError, identityProvider } from '#/access/provider.ts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import {
  IdentityReadError,
  readCurrentUser,
  readRoles,
  readServerVersion,
} from '#/execution/server-identity.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { timeoutSignal } from '#/time/clock.ts'

// What `pnpm dev:connect` asks a server about each answer. Nothing here writes to it.

const REQUEST_TIMEOUT_MS = 10_000
/** Before this release a sign-in token could do anything its user can (GHSA-m4r7-7rrj-gfm2). */
const FIRST_SCOPED_SERIES = [1, 7] as const

const READER_ROLES = neededRoles(false).roles

export type AddressProblem =
  | 'certificate_untrusted'
  | 'certificate_invalid'
  | 'unreachable'
  | 'not_inventree'
  | 'too_old'
  | 'sign_in_off'
  | 'address_differs'
  | 'sign_in_unusable'

export type ClientProblem = 'unreachable' | 'client_refused' | 'client_wrong_kind' | 'unclear'

export type Account =
  | { kind: 'account'; userId: string; username: string; missing: string[]; canBeWritten: boolean }
  | { kind: 'token_refused' }
  | { kind: 'too_old' }
  | { kind: 'unreadable' }

/** One request to the address given, which follows no redirect. */
async function ask(url: URL, options: RequestInit = {}) {
  const { signal, cancel } = timeoutSignal(REQUEST_TIMEOUT_MS)
  try {
    const reply = await fetch(url, { ...options, redirect: 'manual', signal })
    const body: unknown = await reply.json().catch(() => undefined)
    return { status: reply.status, body: (body ?? {}) as Record<string, unknown> }
  } catch {
    return undefined
  } finally {
    cancel()
  }
}

function tooOld(version: unknown) {
  const [, major, minor] = /^(\d+)\.(\d+)/.exec(String(version)) ?? []
  const [firstMajor, firstMinor] = FIRST_SCOPED_SERIES
  // A server may hide its version from strangers; the reader's token gives it later.
  return (
    major !== undefined &&
    (Number(major) < firstMajor || (Number(major) === firstMajor && Number(minor) < firstMinor))
  )
}

const UNTRUSTED_CERTIFICATE =
  /^(SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED|UNABLE_TO_(VERIFY|GET_ISSUER)|CERT_UNTRUSTED)/

/** Why a server gave no answer. Its certificate is checked before anything is sent to it. */
async function silence(url: URL): Promise<AddressProblem> {
  const { signal, cancel } = timeoutSignal(REQUEST_TIMEOUT_MS)
  try {
    await fetch(url, { redirect: 'manual', signal })
    return 'unreachable'
  } catch (error) {
    const code = String((error as { cause?: { code?: unknown } }).cause?.code)
    if (UNTRUSTED_CERTIFICATE.test(code)) {
      return 'certificate_untrusted'
    }
    return /^(CERT_|ERR_TLS_CERT)/.test(code) ? 'certificate_invalid' : 'unreachable'
  } finally {
    cancel()
  }
}

/** Whether people could sign in to the InvenTree at this origin. Sends no secret. */
export async function checkAddress(origin: string): Promise<AddressProblem | undefined> {
  const api = new URL('/api/', origin)
  const root = await ask(api)
  if (!root) {
    return silence(api)
  }
  if (root.body.server !== 'InvenTree') {
    return 'not_inventree'
  }
  if (tooOld(root.body.version)) {
    return 'too_old'
  }
  const discovery = await ask(new URL('/o/.well-known/openid-configuration', origin))
  if (!discovery) {
    return 'unreachable'
  }
  if (discovery.status !== 200 || typeof discovery.body.issuer !== 'string') {
    return 'sign_in_off'
  }
  const issuer = `${origin}/o`
  if (discovery.body.issuer !== issuer) {
    return 'address_differs'
  }
  try {
    // The same reading of it as the app's own, which also refuses an endpoint on another server.
    const provider = identityProvider({ issuer, clientId: 'unchecked', clientSecret: 'unchecked' })
    const login = { state: 'unused', nonce: 'unused', verifier: 'unused' }
    await provider.authorizationUrl(login, `${origin}/`)
  } catch (error) {
    if (error instanceof ProviderError) {
      return 'sign_in_unusable'
    }
    throw error
  }
  return undefined
}

/**
 * Whether InvenTree accepts the client's ID and secret. It is asked to redeem a code that was
 * never issued: InvenTree checks the client first, so its complaint says which one it refused.
 */
export async function checkClient(
  origin: string,
  client: { clientId: string; clientSecret: string },
  redirectUri: string,
): Promise<ClientProblem | undefined> {
  const reply = await ask(new URL('/o/token/', origin), {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'never-issued',
      code_verifier: 'x'.repeat(43),
      redirect_uri: redirectUri,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    }),
  })
  if (!reply) {
    return 'unreachable'
  }
  switch (reply.body.error) {
    case 'invalid_grant':
      return undefined
    case 'invalid_client':
      return 'client_refused'
    case 'unauthorized_client':
      return 'client_wrong_kind'
    default:
      return 'unclear'
  }
}

/** Who a token belongs to, and which of the permissions its role needs are missing. */
async function readAccount(origin: string, token: string, roles: readonly Role[]) {
  const binding = { targetId: 'connect', contextId: 'connect' }
  const reads = inventoryTransport(
    {
      ...binding,
      kind: 'protected-read-only',
      origin,
      protectedOrigins: [origin],
      credential: token,
    },
    undefined,
    { refuseEcho: true },
  )
  const server: InventreeVersion = await readServerVersion(reads, binding)
  if (tooOld(server.version)) {
    return { kind: 'too_old' as const }
  }
  const user = await readCurrentUser(reads, binding)
  return {
    kind: 'account' as const,
    ...user,
    missing: missingRoles(await readRoles(reads, binding), roles),
    canBeWritten: inventreeSupported(DESIGNATED_FIFTH_EFFECTS_CAPABILITY, server),
  }
}

export async function checkAccount(
  origin: string,
  token: string,
  role: 'reader' | 'writer',
): Promise<Account> {
  const roles = role === 'writer' ? WRITE_ROLES : READER_ROLES
  try {
    return await readAccount(origin, token, roles)
  } catch (error) {
    // The cause can quote the server's reply, so only what went wrong is kept.
    const refused = error instanceof IdentityReadError && error.tokenRefused
    return { kind: refused ? 'token_refused' : 'unreadable' }
  }
}
