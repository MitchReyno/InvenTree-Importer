import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { canonical } from '@invimport/contracts/json'
import { Id } from '@invimport/contracts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { EFFECTS_CAPABILITY, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { readRunnerConfig } from '#/review/runner/runner-config.ts'
import { effectsRunnerConfigNames } from '#/operations/effects-activation.service.ts'
import { developmentRuntimeUrl } from './postgres-url.ts'
import { registerConfigSecrets } from '#/redaction/secrets.ts'
import { developmentTarget, type DevelopmentTarget } from './target.ts'

export interface FakeDevState {
  version: 1
  serverId?: string
  databaseName: string
  identity: { actor: string; target: string; context: string }
  apiUrl: string
  processingUrl: string
  mediaUrl: string
  fakeUrl: string
  runnerConfig: ManualRunnerConfig
  runnerConfigPath: string
  /** The earlier deployment's verify-only runner, once the effects activation has moved to `/3`. */
  verifyRunnerConfigPath?: string
  blobRoot: string
  channelSecret: string
}

export interface ReadOnlyDevState {
  version: 2
  serverId?: string
  databaseName: string
  identity: { actor: string; target: string; context: string }
  apiUrl: string
  processingUrl: string
  mediaUrl: string
  schedulerUrl: string
  blobRoot: string
  channelSecret: string
  target: Extract<DevelopmentTarget, { kind: 'read-only' }>
}

/**
 * A writable local stack's runner: its roles, its designated deployment and where its private
 * configuration is. The writer token is never here; setup puts it in that configuration only.
 */
export interface LocalWriterState {
  runnerUrl: string
  applyUrl: string
  deploymentId: string
  runnerConfigPath: string
}

export interface LocalDevState extends Omit<ReadOnlyDevState, 'version' | 'target'> {
  version: 3
  instanceId: string
  target: Extract<DevelopmentTarget, { kind: 'local-inventree' }>
  /** Present once the local stack has been designated and given a runner. */
  writer?: LocalWriterState
}

/** The runner's private configuration, beside the gate in retained state. */
export function localRunnerConfigPath(root: string) {
  return join(root, 'retained/runner.json')
}

function localWriter(value: unknown, root: string, databaseName: string): LocalWriterState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_local_writer_state')
  }
  const fields = value as Record<string, unknown>
  if (
    Object.keys(fields).sort().join(',') !== 'applyUrl,deploymentId,runnerConfigPath,runnerUrl' ||
    typeof fields.deploymentId !== 'string' ||
    !new RegExp(Id.pattern!).test(fields.deploymentId) ||
    fields.runnerConfigPath !== localRunnerConfigPath(root) ||
    typeof fields.runnerUrl !== 'string' ||
    typeof fields.applyUrl !== 'string'
  ) {
    throw new Error('invalid_local_writer_state')
  }
  developmentRuntimeUrl(fields.runnerUrl, databaseName)
  developmentRuntimeUrl(fields.applyUrl, databaseName)
  return fields as unknown as LocalWriterState
}

export type DevState = FakeDevState | ReadOnlyDevState | LocalDevState

/** App state belongs to one database server; state from another server, or none, is stale. */
export function assertStateServer(state: { serverId?: unknown }, serverId: string): void {
  if (state.serverId !== serverId) {
    throw new Error('development_state_server_changed')
  }
}

export function schedulerUrl(state: DevState): string {
  return state.version === 1 ? state.runnerConfig.schedulerDatabaseUrl : state.schedulerUrl
}

function readonlyState(
  value: Record<string, unknown>,
  root: string,
): ReadOnlyDevState | LocalDevState {
  const local = value.version === 3
  if (local && (typeof value.instanceId !== 'string' || !/^[a-f0-9]{32}$/.test(value.instanceId))) {
    throw new Error('invalid_dev_state')
  }
  if (
    typeof value.schedulerUrl !== 'string' ||
    value.schedulerUrl.length > 4096 ||
    value.blobRoot !== join(root, 'retained/blobs')
  ) {
    throw new Error('invalid_readonly_dev_state')
  }
  const target = value.target
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    throw new Error('invalid_readonly_dev_target')
  }
  const fields = target as Record<string, unknown>
  if (
    Object.keys(fields).sort().join(',') !== 'credentialRef,kind,origin' ||
    fields.kind !== (local ? 'local-inventree' : 'read-only') ||
    typeof fields.origin !== 'string' ||
    typeof fields.credentialRef !== 'string'
  ) {
    throw new Error('invalid_readonly_dev_target')
  }
  const binding = local
    ? developmentTarget({ INTAKE_TARGET_PROFILE: 'local-inventree' })
    : developmentTarget({
        INTAKE_TARGET_PROFILE: 'read-only',
        INTAKE_READ_ORIGIN: fields.origin,
        INTAKE_CREDENTIAL_REF: fields.credentialRef,
      })
  if (
    binding.kind === 'fake' ||
    binding.origin !== fields.origin ||
    binding.credentialRef !== fields.credentialRef
  ) {
    throw new Error('invalid_readonly_dev_target')
  }
  const state = value as unknown as ReadOnlyDevState | LocalDevState
  for (const url of [state.apiUrl, state.processingUrl, state.mediaUrl, state.schedulerUrl]) {
    developmentRuntimeUrl(url, state.databaseName)
  }
  if (!local && value.writer !== undefined) {
    throw new Error('invalid_local_writer_state')
  }
  if (local && value.writer !== undefined) {
    localWriter(value.writer, root, state.databaseName)
  }
  return state
}

export async function readDevState(root: string): Promise<DevState> {
  if ((await realpath(root)) !== root) {
    throw new Error('private_dev_state_required')
  }
  const path = join(root, 'app.json')
  const stat = await lstat(path)
  if (
    stat.size > DEV_STATE_MAX_BYTES ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077
  ) {
    throw new Error('private_dev_state_required')
  }
  return parseDevState(root, await readFile(path, 'utf8'))
}

const DEV_STATE_MAX_BYTES = 32768

/** A dev state from the text of `<root>/app.json`, with the reader's size limit and checks. */
export async function parseDevState(root: string, text: string): Promise<DevState> {
  if (Buffer.byteLength(text) > DEV_STATE_MAX_BYTES) {
    throw new Error('private_dev_state_required')
  }
  // TODO(#815): a parse error's message can quote credential text before it is registered.
  const value: unknown = JSON.parse(text)
  registerConfigSecrets(value)
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    (value.version !== 1 && value.version !== 2 && value.version !== 3) ||
    !('databaseName' in value) ||
    typeof value.databaseName !== 'string' ||
    !/^intake_dev_[a-f0-9]{32}$/.test(value.databaseName)
  ) {
    throw new Error('invalid_dev_state')
  }
  const raw = value as Record<string, unknown>
  for (const key of ['apiUrl', 'processingUrl', 'mediaUrl', 'blobRoot', 'channelSecret']) {
    if (typeof raw[key] !== 'string' || (raw[key] as string).length > 4096) {
      throw new Error('invalid_dev_state')
    }
  }
  const identity = raw.identity
  if (!identity || typeof identity !== 'object') {
    throw new Error('invalid_dev_identity')
  }
  const identityFields = identity as Record<string, unknown>
  for (const key of ['actor', 'target', 'context']) {
    if (
      typeof identityFields[key] !== 'string' ||
      !new RegExp(Id.pattern!).test(identityFields[key] as string)
    ) {
      throw new Error('invalid_dev_identity')
    }
  }
  if (typeof raw.channelSecret !== 'string' || !/^[a-f0-9]{64}$/.test(raw.channelSecret)) {
    throw new Error('invalid_dev_channel')
  }
  if (
    raw.serverId !== undefined &&
    (typeof raw.serverId !== 'string' || !/^[a-f0-9]{32}$/.test(raw.serverId))
  ) {
    throw new Error('invalid_dev_state')
  }
  if (raw.version === 2 || raw.version === 3) {
    return readonlyState(raw, root)
  }
  for (const key of ['fakeUrl', 'runnerConfigPath']) {
    if (typeof raw[key] !== 'string' || (raw[key] as string).length > 4096) {
      throw new Error('invalid_dev_state')
    }
  }
  const runner = raw.runnerConfig
  if (!runner || typeof runner !== 'object') {
    throw new Error('invalid_dev_runner')
  }
  const config = runner as Record<string, unknown>
  for (const key of [
    'runnerDatabaseUrl',
    'schedulerDatabaseUrl',
    'applyDatabaseUrl',
    'gateRoot',
    'deploymentId',
    'mediaBlobRoot',
  ]) {
    if (typeof config[key] !== 'string') {
      throw new Error('invalid_dev_runner')
    }
  }
  const profile = config.profile
  if (!profile || typeof profile !== 'object') {
    throw new Error('invalid_dev_profile')
  }
  const fields = profile as Record<string, unknown>
  if (
    fields.kind !== 'owned-disposable' ||
    fields.targetId !== identityFields.target ||
    fields.contextId !== identityFields.context ||
    fields.credential !== 'owned-fake-token' ||
    fields.attachmentCapability !== MEDIA_CAPABILITY ||
    (fields.effectsCapability !== EFFECTS_CAPABILITY &&
      fields.effectsCapability !== STAGE_EFFECTS_CAPABILITY)
  ) {
    throw new Error('invalid_dev_profile')
  }
  if (
    typeof fields.origin !== 'string' ||
    !Array.isArray(fields.protectedOrigins) ||
    fields.protectedOrigins.some((origin) => typeof origin !== 'string')
  ) {
    throw new Error('invalid_dev_profile')
  }
  // The effects activation moves the writer to its `/3` configuration and keeps the earlier one.
  const migrated = fields.effectsCapability === STAGE_EFFECTS_CAPABILITY
  const names = effectsRunnerConfigNames(String(config.deploymentId))
  const runnerPath = migrated ? `retained/${names.stage}` : 'retained/runner.json'
  const verifyPath = migrated ? join(root, 'retained', names.verify) : undefined
  if (
    raw.runnerConfigPath !== join(root, runnerPath) ||
    raw.verifyRunnerConfigPath !== verifyPath ||
    raw.blobRoot !== join(root, 'retained/blobs') ||
    config.mediaBlobRoot !== raw.blobRoot ||
    config.gateRoot !== join(root, 'retained/gate') ||
    !new RegExp(Id.pattern!).test(config.deploymentId as string)
  ) {
    throw new Error('invalid_dev_paths')
  }
  const runnerStat = await lstat(raw.runnerConfigPath as string)
  if (
    !runnerStat.isFile() ||
    runnerStat.isSymbolicLink() ||
    runnerStat.uid !== process.getuid?.() ||
    runnerStat.mode & 0o077 ||
    runnerStat.size > 32768
  ) {
    throw new Error('private_dev_runner_required')
  }
  const retainedRunner = JSON.parse(await readFile(raw.runnerConfigPath as string, 'utf8'))
  if (canonical(retainedRunner) !== canonical(config)) {
    throw new Error('dev_runner_binding_changed')
  }
  if (verifyPath) {
    await requireVerifyRunner(verifyPath, config)
  }
  const state = value as FakeDevState
  for (const address of [
    state.apiUrl,
    state.processingUrl,
    state.mediaUrl,
    state.fakeUrl,
    state.runnerConfig.runnerDatabaseUrl,
    state.runnerConfig.applyDatabaseUrl,
    state.runnerConfig.schedulerDatabaseUrl,
  ]) {
    developmentRuntimeUrl(address, state.databaseName)
  }
  if (state.runnerConfig.profile.kind !== 'owned-disposable') {
    throw new Error('owned_dev_fake_required')
  }
  const origin = new URL(state.runnerConfig.profile.origin)
  if (
    origin.protocol !== 'http:' ||
    origin.hostname !== '127.0.0.1' ||
    origin.origin !== state.runnerConfig.profile.origin
  ) {
    throw new Error('owned_dev_fake_required')
  }
  return state
}

/**
 * The earlier deployment's verify-only runner beside a migrated `/3` writer: its own deployment,
 * on the same target, gate, roles and media, as the activation wrote it.
 */
async function requireVerifyRunner(path: string, writer: Record<string, unknown>) {
  const verify = await readRunnerConfig(path)
  const writerProfile = writer.profile as Record<string, unknown>
  if (
    verify.verifyOnly !== true ||
    verify.deploymentId === writer.deploymentId ||
    verify.gateRoot !== writer.gateRoot ||
    verify.mediaBlobRoot !== writer.mediaBlobRoot ||
    verify.runnerDatabaseUrl !== writer.runnerDatabaseUrl ||
    verify.applyDatabaseUrl !== writer.applyDatabaseUrl ||
    verify.schedulerDatabaseUrl !== writer.schedulerDatabaseUrl ||
    verify.profile.kind !== 'owned-disposable' ||
    verify.profile.targetId !== writerProfile.targetId ||
    verify.profile.contextId !== writerProfile.contextId ||
    verify.profile.effectsCapability !== EFFECTS_CAPABILITY
  ) {
    throw new Error('dev_verify_runner_binding_changed')
  }
}
