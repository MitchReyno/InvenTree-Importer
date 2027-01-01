import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { strictJson } from '@invimport/contracts/json'
import {
  effectsBuildFor,
  effectsCapable,
  type EffectsCapability,
} from '#/execution/effects/effects-plan.ts'
import { isDesignatedOrigin } from '#/inventory/transport.ts'
import { registerConfigSecrets } from '#/redaction/secrets.ts'
import { capabilityAdmits, capabilityHeldBy } from '#/execution/effects/effects-capability.ts'
import { MEDIA_CAPABILITY, MEDIA_EXECUTOR_BUILD } from '#/execution/media-plan.ts'
import { EXECUTOR_BUILD, id } from '#/execution/plan.ts'
import type { ManualRunnerConfig } from './runner.service.ts'

/** Development setup and the process tests wait for "manual runner ready" in this line. */
export function runnerReadyLine(profile: Pick<ManualRunnerConfig['profile'], 'kind'>) {
  return `Bench Intake manual runner ready (${profile.kind}).`
}

/** A runner serves one build: its effects version's, else media or stock. */
export function runnerBuild({ profile }: Pick<ManualRunnerConfig, 'profile'>) {
  const effectsBuild = effectsBuildFor(profile.effectsCapability)
  if (effectsBuild) {
    return effectsBuild
  }
  return profile.attachmentCapability === MEDIA_CAPABILITY ? MEDIA_EXECUTOR_BUILD : EXECUTOR_BUILD
}

/** Reads a manual runner's private config. Only a separately provisioned config contains an
 * apply capability: the owned fake's, or a designated server's with its writer token.
 */
export async function readRunnerConfig(path: string): Promise<ManualRunnerConfig> {
  const file = resolve(path)
  const stat = await lstat(file)
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    stat.size > RUNNER_CONFIG_MAX_BYTES
  ) {
    throw new Error('private_manual_runner_configuration_required')
  }
  return parseRunnerConfig(await readFile(file, 'utf8'))
}

const RUNNER_CONFIG_MAX_BYTES = 16384

/** A manual runner's config from its file's text, with the reader's size limit and checks. */
export function parseRunnerConfig(text: string): ManualRunnerConfig {
  if (Buffer.byteLength(text) > RUNNER_CONFIG_MAX_BYTES) {
    throw new Error('private_manual_runner_configuration_required')
  }
  const parsed = strictJson(text)
  registerConfigSecrets(parsed)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid_manual_runner_configuration')
  }
  const value = parsed as Record<string, unknown>
  const keys = [
    'runnerDatabaseUrl',
    'schedulerDatabaseUrl',
    'applyDatabaseUrl',
    'gateRoot',
    'deploymentId',
    'profile',
  ]
  const actualKeys = Object.keys(value).filter(
    (key) => key !== 'mediaBlobRoot' && key !== 'verifyOnly',
  )
  if (value.verifyOnly !== undefined && value.verifyOnly !== true) {
    throw new Error('invalid_manual_runner_configuration')
  }
  if (actualKeys.sort().join(',') !== keys.sort().join(',')) {
    throw new Error('invalid_manual_runner_configuration')
  }
  for (const name of ['runnerDatabaseUrl', 'schedulerDatabaseUrl', 'applyDatabaseUrl'] as const) {
    if (typeof value[name] !== 'string') {
      throw new Error('invalid_manual_runner_configuration')
    }
    const url = new URL(value[name])
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
      throw new Error('local_manual_runner_database_required')
    }
  }
  id(value.deploymentId)
  const rawProfile = value.profile
  if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
    throw new Error('apply_runner_profile_refused')
  }
  const profile = rawProfile as Record<string, unknown>
  id(profile.targetId)
  id(profile.contextId)
  const protectedOrigins = profile.protectedOrigins
  if (
    typeof profile.origin !== 'string' ||
    typeof profile.credential !== 'string' ||
    !profile.credential.trim() ||
    !Array.isArray(protectedOrigins) ||
    !protectedOrigins.length ||
    !protectedOrigins.every((entry): entry is string => URL.canParse(entry)) ||
    // Only the runner's check against the database binds a designated origin.
    profile.designatedOrigin !== undefined
  ) {
    throw new Error('apply_runner_profile_refused')
  }
  const designated = profile.kind === 'designated-inventree'
  if (designated) {
    requireDesignatedRunnerProfile(profile.origin, protectedOrigins, profile)
  } else if (profile.kind !== 'owned-disposable' || !ownedLoopbackOrigin(profile.origin)) {
    throw new Error('apply_runner_profile_refused')
  }
  const capability = profile.effectsCapability as string | undefined
  const effects =
    effectsCapable(capability) &&
    capabilityHeldBy(capability, designated ? 'designated-inventree' : 'owned-disposable')
      ? (capability as EffectsCapability)
      : null
  if (profile.effectsCapability !== undefined && !effects) {
    throw new Error('unsupported_effects_capability')
  }
  const media = profile.attachmentCapability === MEDIA_CAPABILITY
  if (profile.attachmentCapability !== undefined && !media) {
    throw new Error('unsupported_attachment_capability')
  }
  if (media && (typeof value.mediaBlobRoot !== 'string' || !value.mediaBlobRoot.trim())) {
    throw new Error('media_storage_configuration_required')
  }
  // `/4` uploads approved bytes through `/api/attachment/`, so it reads them without owned media.
  const blobs = media || capabilityAdmits(capability, 'stock_attachment')
  if (!blobs && value.mediaBlobRoot !== undefined) {
    throw new Error('media_capability_required')
  }
  if (
    value.mediaBlobRoot !== undefined &&
    (typeof value.mediaBlobRoot !== 'string' || !value.mediaBlobRoot.trim())
  ) {
    throw new Error('media_storage_configuration_required')
  }
  if (typeof value.gateRoot !== 'string' || !value.gateRoot.trim()) {
    throw new Error('private_gate_configuration_required')
  }
  // Each field is validated before crossing into the separately credentialed apply process.
  return {
    runnerDatabaseUrl: String(value.runnerDatabaseUrl),
    schedulerDatabaseUrl: String(value.schedulerDatabaseUrl),
    applyDatabaseUrl: String(value.applyDatabaseUrl),
    deploymentId: String(value.deploymentId),
    gateRoot: value.gateRoot,
    ...(value.mediaBlobRoot !== undefined ? { mediaBlobRoot: String(value.mediaBlobRoot) } : {}),
    ...(value.verifyOnly === true ? { verifyOnly: true as const } : {}),
    profile: designated
      ? {
          kind: 'designated-inventree',
          targetId: String(profile.targetId),
          contextId: String(profile.contextId),
          origin: profile.origin,
          credential: profile.credential,
          protectedOrigins,
          ...(effects ? { effectsCapability: effects } : {}),
        }
      : {
          kind: 'owned-disposable',
          targetId: String(profile.targetId),
          contextId: String(profile.contextId),
          origin: profile.origin,
          credential: profile.credential,
          protectedOrigins,
          ...(media ? { attachmentCapability: MEDIA_CAPABILITY } : {}),
          ...(effects ? { effectsCapability: effects } : {}),
        },
  }
}

function ownedLoopbackOrigin(value: string) {
  const origin = new URL(value)
  // [::1] only for a deployment retained from before 0065; apply checks the row's exact origin.
  return (
    origin.origin === value &&
    origin.protocol === 'http:' &&
    ['127.0.0.1', '[::1]'].includes(origin.hostname)
  )
}

/**
 * A designated runner names its effects capability and no owned media, and protects other origins
 * but never its own. At start the runner checks it against the deployment's designation.
 */
function requireDesignatedRunnerProfile(
  origin: string,
  protectedOrigins: readonly string[],
  profile: Record<string, unknown>,
) {
  const protectsItself = protectedOrigins.some((entry) => new URL(entry).origin === origin)
  if (
    !isDesignatedOrigin(origin) ||
    protectsItself ||
    profile.effectsCapability === undefined ||
    profile.attachmentCapability !== undefined
  ) {
    throw new Error('apply_runner_profile_refused')
  }
}
