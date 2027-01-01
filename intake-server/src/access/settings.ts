import type { DevConfig } from '#/config.ts'

/** The sign-in settings, complete and well formed. The client secret is a file, read separately. */
export interface SignInSettings {
  /** The OpenID Connect issuer, such as `https://inventree.example/o`. */
  issuer: string
  clientId: string
  /** The one InvenTree user allowed to sign in. */
  ownerUserId: string
  /** The addresses browsers reach the app at. The first is the server's own origin. */
  publicOrigins: readonly string[]
}

export type AccessSettings =
  | { mode: 'development-key' }
  | {
      mode: 'inventree-login'
      signIn: SignInSettings | undefined
      /** What to set, or put right, before anyone can sign in. */
      missing: readonly string[]
    }

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]']
const USER_ID = /^[1-9]\d{0,18}$/
const CLIENT_ID = /^[\x21-\x7e]{1,255}$/

/** HTTPS, or plain HTTP that never leaves this computer. */
function isPrivateTransport(url: URL) {
  return (
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname))
  )
}

function parsedIssuer(value: string) {
  const url = URL.canParse(value) ? new URL(value) : undefined
  const plain = url && !url.search && !url.hash && !url.username && !url.password
  if (!url || !plain || !isPrivateTransport(url)) {
    throw new Error('invalid_sign_in_issuer')
  }
  return url
}

function parsedPublicOrigins(value: string | undefined, own: string) {
  const named = (value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  for (const origin of named) {
    const url = URL.canParse(origin) ? new URL(origin) : undefined
    if (!url || url.origin !== origin || !isPrivateTransport(url)) {
      throw new Error('invalid_public_origin')
    }
  }
  return [...new Set([own, ...named])]
}

/**
 * How browsers get access, fixed at startup. A malformed setting refuses to start. An absent one
 * leaves sign-in mode waiting for setup, and never falls back to the development key.
 */
export function accessSettings(env: NodeJS.ProcessEnv, config: DevConfig): AccessSettings {
  const mode = env.INTAKE_ACCESS_MODE || 'development-key'
  if (mode === 'development-key') {
    return { mode }
  }
  if (mode !== 'inventree-login') {
    throw new Error('invalid_access_mode')
  }
  const issuer = env.INTAKE_SIGN_IN_ISSUER ? parsedIssuer(env.INTAKE_SIGN_IN_ISSUER) : undefined
  const clientId = env.INTAKE_SIGN_IN_CLIENT_ID || undefined
  const ownerUserId = env.INTAKE_OWNER_USER_ID || undefined
  if (clientId !== undefined && !CLIENT_ID.test(clientId)) {
    throw new Error('invalid_sign_in_client')
  }
  if (ownerUserId !== undefined && !USER_ID.test(ownerUserId)) {
    throw new Error('invalid_owner_user')
  }
  const publicOrigins = parsedPublicOrigins(env.INTAKE_PUBLIC_ORIGINS, config.origin)

  const missing = [
    ...(issuer ? [] : ['INTAKE_SIGN_IN_ISSUER']),
    ...(clientId ? [] : ['INTAKE_SIGN_IN_CLIENT_ID']),
    ...(ownerUserId ? [] : ['INTAKE_OWNER_USER_ID']),
    ...(config.secretsDir ? [] : ['INTAKE_SECRETS_DIR']),
    ...(env.INTAKE_DATABASE_URL ? [] : ['INTAKE_DATABASE_URL']),
    // Reads keep using the configured token.
    ...(config.apiKey?.trim() ? [] : ['INTAKE_DEV_API_KEY']),
    ...(config.credentialRef === 'unconfigured' ? ['INTAKE_CREDENTIAL_REF'] : []),
  ]
  // Permissions checked on one server would prove nothing about another.
  const readOrigin = env.INTAKE_READ_ORIGIN
  if (!readOrigin || (issuer && new URL(readOrigin).origin !== issuer.origin)) {
    missing.push('INTAKE_READ_ORIGIN')
  }
  if (missing.length > 0 || !issuer || !clientId || !ownerUserId) {
    return { mode, signIn: undefined, missing }
  }
  return {
    mode,
    signIn: { issuer: env.INTAKE_SIGN_IN_ISSUER!, clientId, ownerUserId, publicOrigins },
    missing,
  }
}
