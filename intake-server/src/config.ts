import {
  DevelopmentKeyBootstrap,
  validate,
  type DevelopmentKeyBootstrapDto,
  type SignInBootstrapDto,
} from '@invimport/contracts'
import { isAbsolute, resolve } from 'node:path'
import type { ProcessingConfig } from './processing/attempts/attempts.service.ts'
import { selectableProfile } from './processing/sessions/session-policy.ts'

export interface DevConfig {
  origin: string
  actorId: string
  targetId: string
  targetContextId: string
  credentialRef: string
  apiKey?: string
  /** The owned test fake in development, otherwise a configured InvenTree. */
  targetKind?: 'owned_test' | 'configured'
  /** Owner-only directory for a replacement read token; without it, replacement is refused. */
  secretsDir?: string
}

export interface RuntimeFeatures {
  mediaEnabled: boolean
  /** No database: nothing can be saved, which every response's `X-Intake-History` header says. */
  noDatabase?: boolean
  /** The database history this process serves, read once at startup. */
  historyId?: string
}

/** Explicit injected server configuration only. Never discovers or loads a .env. */
export function devConfig(env: NodeJS.ProcessEnv): DevConfig {
  const config = {
    origin: env.INTAKE_ORIGIN ?? 'http://127.0.0.1:4310',
    actorId: env.INTAKE_ACTOR_ID ?? '00000000-0000-4000-8000-000000000001',
    targetId: env.INTAKE_TARGET_ID ?? '00000000-0000-4000-8000-000000000002',
    targetContextId: env.INTAKE_TARGET_CONTEXT_ID ?? '00000000-0000-4000-8000-000000000003',
    credentialRef: env.INTAKE_CREDENTIAL_REF ?? 'unconfigured',
    apiKey: env.INTAKE_DEV_API_KEY,
    targetKind:
      env.INTAKE_TARGET_PROFILE === 'fake' ? ('owned_test' as const) : ('configured' as const),
    // Normalized once, so every check and file operation names the same directory entry.
    secretsDir: env.INTAKE_SECRETS_DIR ? resolve(env.INTAKE_SECRETS_DIR) : undefined,
  }
  const url = new URL(config.origin)
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:' || url.origin !== config.origin) {
    throw new Error('loopback_origin_required')
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(config.credentialRef)) {
    throw new Error('invalid_credential_reference')
  }
  // Relative paths would follow the server's working directory, not the operator's intent.
  if (env.INTAKE_SECRETS_DIR && !isAbsolute(env.INTAKE_SECRETS_DIR)) {
    throw new Error('invalid_secrets_directory')
  }
  validate('Bootstrap', bootstrap(config))
  return Object.freeze(config)
}

export function bootstrap(
  config: DevConfig,
  csrfToken: string | null = null,
  features: RuntimeFeatures = { mediaEnabled: false },
): DevelopmentKeyBootstrapDto {
  return {
    mode: DevelopmentKeyBootstrap.properties.mode.const,
    banner: DevelopmentKeyBootstrap.properties.banner.const,
    status:
      config.apiKey?.trim() && config.credentialRef !== 'unconfigured'
        ? 'configured'
        : 'setup_required',
    permission_gate: 'not_checked',
    csrf_token: csrfToken,
    ...servedIdentity(config, features),
  }
}

/** Bootstrap in sign-in mode, where a browser's access depends on its session. */
export function signInBootstrap(
  config: DevConfig,
  access: Pick<SignInBootstrapDto, 'status' | 'missing_permissions' | 'csrf_token'>,
  features: RuntimeFeatures,
): SignInBootstrapDto {
  return { mode: 'inventree-login', ...access, ...servedIdentity(config, features) }
}

function servedIdentity(config: DevConfig, features: RuntimeFeatures) {
  return {
    actor_id: config.actorId,
    target_id: config.targetId,
    target_context_id: config.targetContextId,
    mutation_enabled: false as const,
    media_enabled: features.mediaEnabled,
    ...(features.historyId ? { history_id: features.historyId } : {}),
  }
}

/** Server-only profile choice. No credential or native executable crosses this boundary. */
export function processingConfig(config: DevConfig, env: NodeJS.ProcessEnv): ProcessingConfig {
  const profileId = env.INTAKE_PROCESSING_PROFILE ?? 'synthetic-session/1'
  if (!selectableProfile(profileId)) {
    throw new Error('unsupported_processing_profile')
  }
  const syntheticRoute = env.INTAKE_SYNTHETIC_ROUTE ?? 'local'
  if (syntheticRoute !== 'local') {
    throw new Error('unsupported_synthetic_route')
  }
  return Object.freeze({
    actorId: config.actorId,
    targetId: config.targetId,
    targetContextId: config.targetContextId,
    channelSecret: env.INTAKE_PROCESSING_CHANNEL_SECRET ?? '',
    profileId,
    syntheticRoute,
  })
}

/**
 * The test and demo switch that lets Review offer catalogue drafts on a deployment whose
 * capability doesn't admit `catalogue_create`. Only the owned test fake (`INTAKE_TARGET_PROFILE=fake`)
 * takes it, so a configured InvenTree never can; any other use refuses to start. Nothing sets it
 * by default: `pnpm dev` forwards it only when the operator sets it with the mock inventory.
 */
export function catalogueCreationSwitch(env: NodeJS.ProcessEnv, config: DevConfig) {
  const value = env.INTAKE_TEST_CATALOGUE_CREATION
  if (value === undefined || value === '') {
    return false
  }
  if (value !== 'owned_test' || config.targetKind !== 'owned_test') {
    throw new Error('unsupported_catalogue_creation_switch')
  }
  return true
}
