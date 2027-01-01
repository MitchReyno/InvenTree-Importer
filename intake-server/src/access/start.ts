import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import type { DevConfig } from '#/config.ts'
import { log } from '#/events/log.ts'
import { accessChecks } from './checks.service.ts'
import { serverBinding, type AccessContext } from './context.ts'
import { signInGate, type SignInGate } from './gate.ts'
import { sessionKeys } from './keys.ts'
import { neededRoles } from './manifest.ts'
import { identityProvider } from './provider.ts'
import { registerAccess } from './routes.ts'
import { CLIENT_SECRET_FILE, loadClientSecret, loadSessionKey } from './secret-files.ts'
import type { AccessSettings } from './settings.ts'

export interface SignInMode {
  gate: SignInGate
  /** Whether anyone can sign in. When false, every request that needs access is refused. */
  ready: boolean
  /** Adds the sign-in routes. */
  register(app: FastifyInstance): void
}

/**
 * Sign-in mode, or undefined in development-key mode. Incomplete settings give a gate that lets
 * nobody in. They never fall back to the development key.
 */
export async function signInMode(
  settings: AccessSettings,
  config: DevConfig,
  resources: {
    pool: Pool | undefined
    /** Already claimed by this process. */
    secretsDir: string | undefined
    /** Without one, approvals can't write while this process runs. */
    deploymentId: string | undefined
  },
): Promise<SignInMode | undefined> {
  if (settings.mode === 'development-key') {
    return undefined
  }
  const { signIn } = settings
  const { pool, secretsDir } = resources
  const missing = [...settings.missing]
  const clientSecret = secretsDir ? await loadClientSecret(secretsDir) : undefined
  if (secretsDir && !clientSecret) {
    missing.push(CLIENT_SECRET_FILE)
  }
  if (!signIn || !pool || !secretsDir || !clientSecret) {
    log.warn({ event: 'sign_in_setup_required', missing })
    return { gate: signInGate(undefined, undefined), ready: false, register: () => undefined }
  }

  const context: AccessContext = {
    pool,
    provider: identityProvider({ ...signIn, clientSecret }),
    keys: sessionKeys(await loadSessionKey(secretsDir)),
    publicOrigins: signIn.publicOrigins,
    binding: serverBinding(signIn, config),
  }
  // The deployment may be designated while this runs, so having one is enough to need more.
  const checks = accessChecks(context, neededRoles(Boolean(resources.deploymentId)))
  const gate = signInGate(context, checks)
  return { gate, ready: true, register: (app) => registerAccess(app, context, gate, checks) }
}
