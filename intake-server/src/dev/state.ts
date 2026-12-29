import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { canonical } from '@invimport/contracts/json'
import { Id } from '@invimport/contracts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { OWNED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import {
  FAKE_READER_TOKEN,
  FAKE_WRITER_TOKEN,
} from '../../tests/fixtures/inventree-1.5.0-tokens.ts'
import { developmentRuntimeUrl } from './postgres-url.ts'
import { registerConfigSecrets } from '#/redaction/secrets.ts'
import { developmentTarget, type DevelopmentTarget } from './target.ts'
import { localRunnerConfigPath } from './writer-files.ts'

export interface FakeDevState {
  version: 1
  serverId?: string
  databaseName: string
  identity: { actor: string; target: string; context: string }
  apiUrl: string
  processingUrl: string
  mediaUrl: string
  fakeUrl: string
  /** The `owned-fake-effects/5` runner, holding the fake's writer token. */
  runnerConfig: ManualRunnerConfig
  runnerConfigPath: string
  /** The fake's reader token, which the web reads with. */
  readKey: string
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
  /** Only a live app has one: present once its server has been designated. */
  writer?: LocalWriterState
}

/**
 * A writable local stack's or live app's runner: its roles, its designated deployment and where its
 * private configuration is. The writer token is never here; setup puts it in that configuration only.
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

/** An app that writes to a designated server: the local stack, or a live app's. */
export type WritableDevState = LocalDevState | ReadOnlyDevState

export type DevState = FakeDevState | ReadOnlyDevState | LocalDevState

/** App state belongs to one database server; state from another server, or none, is stale. */
export function assertStateServer(state: { serverId?: unknown }, serverId: string): void {
  if (state.serverId !== serverId) {
    throw new Error('development_state_server_changed')
  }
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
  const live = !local && fields.live === true
  if (
    Object.keys(fields).sort().join(',') !==
      (live ? 'credentialRef,kind,live,origin' : 'credentialRef,kind,origin') ||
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
        ...(live ? { INTAKE_LIVE_APP: '1' } : {}),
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
  const writable = local || live
  if (!writable && value.writer !== undefined) {
    throw new Error('invalid_local_writer_state')
  }
  if (writable && value.writer !== undefined) {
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

/**
 * A private file's JSON. The parser's message quotes its input, whose credentials aren't
 * registered yet, so a failure keeps only `code`.
 */
function privateJson(text: string, code: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(code)
  }
}

/** A dev state from the text of `<root>/app.json`, with the reader's size limit and checks. */
export async function parseDevState(root: string, text: string): Promise<DevState> {
  if (Buffer.byteLength(text) > DEV_STATE_MAX_BYTES) {
    throw new Error('private_dev_state_required')
  }
  const value = privateJson(text, 'invalid_dev_state')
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
    fields.credential !== FAKE_WRITER_TOKEN ||
    raw.readKey !== FAKE_READER_TOKEN ||
    fields.attachmentCapability !== MEDIA_CAPABILITY ||
    fields.effectsCapability !== OWNED_FIFTH_EFFECTS_CAPABILITY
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
  if (
    raw.runnerConfigPath !== join(root, 'retained/runner.json') ||
    'verifyRunnerConfigPath' in raw ||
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
  const retainedRunner = privateJson(
    await readFile(raw.runnerConfigPath as string, 'utf8'),
    'invalid_dev_runner',
  )
  if (canonical(retainedRunner) !== canonical(config)) {
    throw new Error('dev_runner_binding_changed')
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
