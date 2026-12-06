import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { strictJson } from '@invimport/contracts/json'
import { effectsCapable, type EffectsCapability } from '#/execution/effects/effects-plan.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { id } from '#/execution/plan.ts'
import type { ManualRunnerConfig } from './runner.ts'

/** Reads a manual runner's private config. Only a separately provisioned config contains the
 * owned fake apply capability.
 */
export async function readRunnerConfig(path: string): Promise<ManualRunnerConfig> {
  const file = resolve(path)
  const stat = await lstat(file)
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    stat.size > 16384
  ) {
    throw new Error('private_manual_runner_configuration_required')
  }
  const parsed = strictJson(await readFile(file, 'utf8'))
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
    throw new Error('owned_fake_manual_runner_required')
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
    !protectedOrigins.every((entry): entry is string => typeof entry === 'string')
  ) {
    throw new Error('owned_fake_manual_runner_required')
  }
  const origin = new URL(profile.origin)
  if (
    profile.kind !== 'owned-disposable' ||
    origin.origin !== profile.origin ||
    origin.protocol !== 'http:' ||
    // [::1] only for a deployment retained from before 0065; apply checks the row's exact origin.
    !['127.0.0.1', '[::1]'].includes(origin.hostname)
  ) {
    throw new Error('owned_fake_manual_runner_required')
  }
  const effects = effectsCapable(profile.effectsCapability as string | undefined)
    ? (profile.effectsCapability as EffectsCapability)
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
  if (!media && value.mediaBlobRoot !== undefined) {
    throw new Error('media_capability_required')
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
    ...(media ? { mediaBlobRoot: String(value.mediaBlobRoot) } : {}),
    ...(value.verifyOnly === true ? { verifyOnly: true as const } : {}),
    profile: {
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
