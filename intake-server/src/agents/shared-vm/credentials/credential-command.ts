import { systemClock } from '#/time/clock.ts'
import { registerSecret } from '#/redaction/secrets.ts'
// The paired command endpoint manages token, sign-in and API-key versions. Like the status endpoint, only the paired coordinator can connect, and it
// needs no management key. It is a socket of its own, so the status socket keeps no action.
import { createHash } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { once } from 'node:events'
import { createServer, type Server, type Socket } from 'node:net'
import { connect, type ConnectionOptions } from 'node:tls'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { settled } from '#/events/settled.ts'
import { ENDED_EXPIRED, type CodexAccount, type CodexActionResult } from './codex-login.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import {
  decodeDefaultFact,
  defaultOf,
  OWNER_ID_PATTERN,
  VERSION_ID_PATTERN,
  VersionLimitError,
  type CheckedBy,
  type DefaultFact,
  type StoreState,
  type VersionStore,
} from './credential-versions.ts'
import type { TokenCheck } from './claude-token-check.ts'
import { finishRecordedChange } from './credential-intent.ts'
import { discardLog, type EventLog } from '#/events/log.ts'

export const COMMAND_PROTOCOL = 'bench-credential-command/3'
/** Earlier guests' greetings, recognised so this worker can answer them as outdated. */
export const LEGACY_COMMAND_PROTOCOLS = [
  'bench-credential-command/1',
  'bench-credential-command/2',
] as const
/** Beside the status socket, in the credential container's private `/tmp`. */
export const COMMAND_SOCKET = '/tmp/bench-status/command.sock'
/** Room for a Claude token of the longest accepted shape. */
export const COMMAND_FRAME_LIMIT = 8192
/** The relay's connection, with room for one reconnect. */
const MAX_COMMAND_CONNECTIONS = 2

/** The token shape the guest accepts, as the dialog checks it. API keys are refused. */
export const CLAUDE_TOKEN_PATTERN = /^sk-ant-oat01-[A-Za-z0-9_-]{10,2048}$/
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const loginIdPattern = /^[a-fA-F0-9-]{36}$/

export type ClaudeCommand =
  | { provider: 'claude'; action: 'read' }
  | { provider: 'claude'; action: 'save'; revision: string; token: string }
  | { provider: 'claude'; action: 'remove'; revision: string }
  | { provider: 'claude'; action: 'check'; kind: 'token'; token: string; owner_id: string }
  | { provider: 'claude'; action: 'recheck'; kind: 'token'; version_id: string }
  | { provider: 'claude'; action: 'list'; kind: 'token' }
  | {
      provider: 'claude'
      action: 'delete'
      kind: 'token'
      version_id: string
      owner_id: string
    }

/** A listed version: its ID, how it was checked, its model count and owner, never its secret. */
export interface ListedVersion {
  version_id: string
  age_ms: number
  checked: CheckedBy
  model_count: number | null
  owner_id: string | null
}

/** Today's sign-in actions, which promote a completed sign-in to the default, until PR-D. */
export type CodexAction = 'status' | 'start' | 'cancel' | 'disconnect'
export type CodexCommand =
  | { provider: 'codex'; action: CodexAction; login_id?: string }
  | { provider: 'codex'; action: 'start_sign_in_hold'; owner_id: string }
  | {
      provider: 'codex'
      action: 'poll_sign_in_hold' | 'cancel_sign_in_hold'
      login_id: string
      owner_id: string
    }
  | { provider: 'codex'; action: 'recheck'; kind: 'signin'; version_id: string }
  | { provider: 'codex'; action: 'list'; kind: 'signin' }
  | {
      provider: 'codex'
      action: 'delete'
      kind: 'signin'
      version_id: string
      owner_id: string
    }

export type KeyCommand = { provider: StatusProvider; kind: 'key' } & (
  | { action: 'check'; key: string; owner_id: string }
  | { action: 'list' }
  | { action: 'recheck' | 'status'; version_id: string }
  | { action: 'delete'; version_id: string; owner_id: string }
)
export type CredentialCommand = ClaudeCommand | CodexCommand | KeyCommand
export type KeyResult = 'accepted' | 'refused' | 'unavailable' | 'missing'
type KeyAnswer = { provider: StatusProvider; kind: 'key' } & (
  | {
      outcome: 'held'
      version_id: string
      checked_at: string
      checked: 'provider'
      model_count: number
    }
  | {
      outcome: 'checked'
      version_id: string
      result: KeyResult
      checked_at: string | null
      saved_at: string | null
    }
  | { outcome: 'versions'; default: DefaultFact; versions: ListedVersion[] }
  | { outcome: 'refused' | 'version_limit' | 'is_default' | 'in_use' | 'not_owned' }
  | { outcome: 'deleted'; version_id: string }
)

export function isKeyCommand(command: CredentialCommand): command is KeyCommand {
  return 'kind' in command && command.kind === 'key'
}

/**
 * The guest's answer. A save or remove names the revision it made; `stale` changed nothing. Codex
 * answers what `CodexAccount.action` returned. `busy` means another command is running here.
 */
export type GuestCommandAnswer = KeyAnswer | SubscriptionAnswer
type SubscriptionAnswer =
  | {
      provider: StatusProvider
      outcome: 'rechecked'
      version_id: string
      result: KeyResult | 'checking'
    }
  | { provider: 'claude'; outcome: 'read'; saved: boolean; revision: string; default: DefaultFact }
  | { provider: 'claude'; outcome: 'saved' | 'removed'; revision: string; default: DefaultFact }
  | { provider: 'claude'; outcome: 'stale' }
  | {
      provider: 'claude'
      outcome: 'held'
      version_id: string
      model_count: number
      checked: 'provider'
    }
  | {
      provider: 'claude'
      outcome: 'refused' | 'version_limit' | 'in_use' | 'is_default' | 'not_owned'
    }
  | { provider: 'claude'; outcome: 'deleted'; version_id: string }
  | {
      provider: 'claude'
      outcome: 'versions'
      kind: 'token'
      default: DefaultFact
      versions: ListedVersion[]
    }
  | {
      provider: 'codex'
      outcome: 'pending'
      login_id: string
      verification_url: string
      user_code: string
    }
  | { provider: 'codex'; outcome: 'connected' | 'disconnected'; default: DefaultFact }
  | { provider: 'codex'; outcome: 'denied' }
  | { provider: 'codex'; outcome: 'held'; version_id: string }
  | { provider: 'codex'; outcome: 'version_limit' | 'in_use' | 'is_default' | 'not_owned' }
  | { provider: 'codex'; outcome: 'deleted'; version_id: string }
  | {
      provider: 'codex'
      outcome: 'versions'
      kind: 'signin'
      default: DefaultFact
      versions: ListedVersion[]
    }
  // The action only ended a sign-in attempt that had expired.
  | { provider: 'codex'; outcome: 'expired' }
  | { provider: StatusProvider; outcome: 'busy' | 'unavailable' }

function hasExactly(value: Record<string, unknown>, keys: string[]) {
  const present = Object.keys(value).sort()
  return present.length === keys.length && [...keys].sort().every((key, i) => present[i] === key)
}

function record(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}

/** The command a coordinator sent, for this provider only; anything else is refused. */
export function credentialCommand(provider: StatusProvider, value: unknown): CredentialCommand {
  const command = record(value)
  if (!command || command.provider !== provider) {
    throw new Error('invalid_credential_command')
  }
  if (command.action === 'recheck' && command.kind !== 'key') {
    if (
      typeof command.version_id !== 'string' ||
      !VERSION_ID_PATTERN.test(command.version_id) ||
      !hasExactly(command, ['provider', 'kind', 'action', 'version_id'])
    ) {
      throw new Error('invalid_credential_command')
    }
    if (provider === 'claude' && command.kind === 'token') {
      return { provider, kind: 'token', action: 'recheck', version_id: command.version_id }
    }
    if (provider === 'codex' && command.kind === 'signin') {
      return { provider, kind: 'signin', action: 'recheck', version_id: command.version_id }
    }
    throw new Error('invalid_credential_command')
  }
  const parsed =
    command.kind === 'key'
      ? keyCommand(provider, command)
      : provider === 'claude'
        ? claudeCommand(command)
        : codexCommand(command)
  if (!parsed) {
    throw new Error('invalid_credential_command')
  }
  return parsed
}

function keyCommand(
  provider: StatusProvider,
  value: Record<string, unknown>,
): KeyCommand | undefined {
  const base = { provider, kind: 'key' } as const
  const fields = ['provider', 'kind', 'action']
  const { action, key, version_id, owner_id } = value
  if (action === 'list' && hasExactly(value, fields)) {
    return { ...base, action }
  }
  if (
    action === 'check' &&
    hasExactly(value, [...fields, 'key', 'owner_id']) &&
    typeof key === 'string' &&
    typeof owner_id === 'string' &&
    OWNER_ID_PATTERN.test(owner_id)
  ) {
    const pattern =
      provider === 'claude'
        ? /^sk-ant-api03-[A-Za-z0-9_-]{10,2048}$/
        : /^sk-(?!ant-)[A-Za-z0-9_-]{10,2048}$/
    if (pattern.test(key)) {
      return { ...base, action, key: registerSecret(key, 'api key'), owner_id }
    }
  }
  if (typeof version_id !== 'string' || !VERSION_ID_PATTERN.test(version_id)) {
    return undefined
  }
  fields.push('version_id')
  if ((action === 'status' || action === 'recheck') && hasExactly(value, fields)) {
    return { ...base, action, version_id }
  }
  if (
    action === 'delete' &&
    typeof owner_id === 'string' &&
    OWNER_ID_PATTERN.test(owner_id) &&
    hasExactly(value, [...fields, 'owner_id'])
  ) {
    return { ...base, action, version_id, owner_id }
  }
  return undefined
}

function claudeCommand(command: Record<string, unknown>): ClaudeCommand | undefined {
  const revision = command.revision
  const validRevision = typeof revision === 'string' && uuid.test(revision)
  if (command.action === 'read' && hasExactly(command, ['provider', 'action'])) {
    return { provider: 'claude', action: 'read' }
  }
  if (
    command.action === 'remove' &&
    validRevision &&
    hasExactly(command, ['provider', 'action', 'revision'])
  ) {
    return { provider: 'claude', action: 'remove', revision }
  }
  const token = command.token
  const validToken = typeof token === 'string' && CLAUDE_TOKEN_PATTERN.test(token)
  if (
    command.action === 'save' &&
    validRevision &&
    validToken &&
    hasExactly(command, ['provider', 'action', 'revision', 'token'])
  ) {
    return { provider: 'claude', action: 'save', revision, token }
  }
  return claudeVersionCommand(command)
}

/** The version 2 commands: check a token into a held version, list versions, delete one. */
function claudeVersionCommand(command: Record<string, unknown>): ClaudeCommand | undefined {
  if (command.kind !== 'token') {
    return undefined
  }
  const token = command.token
  const ownerId = command.owner_id
  const validOwner = typeof ownerId === 'string' && OWNER_ID_PATTERN.test(ownerId)
  if (
    command.action === 'check' &&
    typeof token === 'string' &&
    CLAUDE_TOKEN_PATTERN.test(token) &&
    validOwner &&
    hasExactly(command, ['provider', 'action', 'kind', 'token', 'owner_id'])
  ) {
    return { provider: 'claude', action: 'check', kind: 'token', token, owner_id: ownerId }
  }
  if (command.action === 'list' && hasExactly(command, ['provider', 'action', 'kind'])) {
    return { provider: 'claude', action: 'list', kind: 'token' }
  }
  const versionId = command.version_id
  if (
    command.action === 'delete' &&
    typeof versionId === 'string' &&
    VERSION_ID_PATTERN.test(versionId) &&
    validOwner &&
    hasExactly(command, ['provider', 'action', 'kind', 'version_id', 'owner_id'])
  ) {
    return {
      provider: 'claude',
      action: 'delete',
      kind: 'token',
      version_id: versionId,
      owner_id: ownerId,
    }
  }
  return undefined
}

const CODEX_ACTIONS = new Set<unknown>(['status', 'start', 'cancel', 'disconnect'])

function codexCommand(command: Record<string, unknown>): CodexCommand | undefined {
  if (!CODEX_ACTIONS.has(command.action)) {
    return codexVersionCommand(command)
  }
  const action = command.action as CodexAction
  if (hasExactly(command, ['provider', 'action'])) {
    return { provider: 'codex', action }
  }
  const loginId = command.login_id
  if (
    typeof loginId === 'string' &&
    loginIdPattern.test(loginId) &&
    hasExactly(command, ['provider', 'action', 'login_id'])
  ) {
    return { provider: 'codex', action, login_id: loginId }
  }
  return undefined
}

/** The version 2 commands: the sign-in hold flow, list and delete. */
function codexVersionCommand(command: Record<string, unknown>): CodexCommand | undefined {
  const action = command.action
  const ownerId = command.owner_id
  const validOwner = typeof ownerId === 'string' && OWNER_ID_PATTERN.test(ownerId)
  if (
    action === 'start_sign_in_hold' &&
    validOwner &&
    hasExactly(command, ['provider', 'action', 'owner_id'])
  ) {
    return { provider: 'codex', action, owner_id: ownerId }
  }
  const loginId = command.login_id
  if (
    (action === 'poll_sign_in_hold' || action === 'cancel_sign_in_hold') &&
    typeof loginId === 'string' &&
    loginIdPattern.test(loginId) &&
    validOwner &&
    hasExactly(command, ['provider', 'action', 'login_id', 'owner_id'])
  ) {
    return { provider: 'codex', action, login_id: loginId, owner_id: ownerId }
  }
  if (command.kind !== 'signin') {
    return undefined
  }
  if (action === 'list' && hasExactly(command, ['provider', 'action', 'kind'])) {
    return { provider: 'codex', action: 'list', kind: 'signin' }
  }
  const versionId = command.version_id
  if (
    action === 'delete' &&
    typeof versionId === 'string' &&
    VERSION_ID_PATTERN.test(versionId) &&
    validOwner &&
    hasExactly(command, ['provider', 'action', 'kind', 'version_id', 'owner_id'])
  ) {
    return {
      provider: 'codex',
      action: 'delete',
      kind: 'signin',
      version_id: versionId,
      owner_id: ownerId,
    }
  }
  return undefined
}

function validSubscriptionCheck(
  provider: StatusProvider,
  result: unknown,
): result is KeyResult | 'checking' {
  if (result === 'missing' || result === 'unavailable') {
    return true
  }
  return provider === 'codex'
    ? result === 'checking'
    : result === 'accepted' || result === 'refused'
}

/** Accepts only the listed answer shapes for `provider`, so nothing else a guest sends is passed on. */
export function guestCommandAnswer(provider: StatusProvider, value: unknown): GuestCommandAnswer {
  const answer = record(value)
  if (answer?.provider === provider && answer.outcome === 'rechecked') {
    const { version_id, result } = answer
    if (
      validSubscriptionCheck(provider, result) &&
      typeof version_id === 'string' &&
      VERSION_ID_PATTERN.test(version_id) &&
      hasExactly(answer, ['provider', 'outcome', 'version_id', 'result'])
    ) {
      return { provider, outcome: 'rechecked', version_id, result }
    }
    throw new Error('invalid_credential_answer')
  }
  let parsed: GuestCommandAnswer | undefined
  if (answer?.provider === provider && answer.kind === 'key') {
    parsed = keyAnswer(provider, answer)
  } else if (answer?.provider === 'claude' && provider === 'claude') {
    parsed = claudeAnswer(answer)
  } else if (answer?.provider === 'codex' && provider === 'codex') {
    parsed = codexAnswer(answer)
  }
  if (!parsed) {
    throw new Error('invalid_credential_answer')
  }
  return parsed
}

/** Decode an answer for the operation sent, retaining uncertainty when its identity differs. */
export function commandAnswer(command: CredentialCommand, value: unknown): GuestCommandAnswer {
  const answer = guestCommandAnswer(command.provider, value)
  const keyAnswer = 'kind' in answer && answer.kind === 'key'
  if (answer.outcome !== 'busy' && answer.outcome !== 'unavailable') {
    const subscriptionCheck = command.action === 'recheck' && command.kind !== 'key'
    if (subscriptionCheck !== (answer.outcome === 'rechecked')) {
      throw new Error('invalid_credential_answer')
    }
    if (isKeyCommand(command) !== keyAnswer) {
      throw new Error('invalid_credential_answer')
    }
    if (isKeyCommand(command)) {
      const outcomes = {
        check: ['held', 'refused', 'version_limit'],
        list: ['versions'],
        recheck: ['checked'],
        status: ['checked'],
        delete: ['deleted', 'in_use', 'is_default', 'not_owned'],
      }
      if (!outcomes[command.action].includes(answer.outcome)) {
        throw new Error('invalid_credential_answer')
      }
    }
  }
  if (
    'version_id' in command &&
    'version_id' in answer &&
    command.version_id !== answer.version_id
  ) {
    throw new Error('invalid_credential_answer')
  }
  return answer
}

function refusal(
  answer: Record<string, unknown>,
  provider: StatusProvider,
): SubscriptionAnswer | undefined {
  const outcome = answer.outcome
  const known = outcome === 'busy' || outcome === 'unavailable'
  if (known && hasExactly(answer, ['provider', 'outcome'])) {
    return { provider, outcome }
  }
  return undefined
}

const MAX_LISTED_VERSIONS = 32

function listedVersions(value: unknown): ListedVersion[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_LISTED_VERSIONS) {
    return undefined
  }
  const versions: ListedVersion[] = []
  for (const entry of value) {
    const version = record(entry)
    const checked = version?.checked
    const knownCheck =
      checked === 'provider' ||
      checked === 'shape_only' ||
      checked === 'imported' ||
      checked === 'unchecked'
    const count = version?.model_count
    const validCount = count === null || (Number.isSafeInteger(count) && (count as number) >= 0)
    const owner = version?.owner_id
    const validOwner = owner === null || (typeof owner === 'string' && OWNER_ID_PATTERN.test(owner))
    if (
      !version ||
      typeof version.version_id !== 'string' ||
      !VERSION_ID_PATTERN.test(version.version_id) ||
      !Number.isSafeInteger(version.age_ms) ||
      (version.age_ms as number) < 0 ||
      !knownCheck ||
      !validCount ||
      !validOwner ||
      !hasExactly(version, ['version_id', 'age_ms', 'checked', 'model_count', 'owner_id'])
    ) {
      return undefined
    }
    versions.push({
      version_id: version.version_id,
      age_ms: version.age_ms as number,
      checked: checked as CheckedBy,
      model_count: count as number | null,
      owner_id: owner as string | null,
    })
  }
  return versions
}

function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  )
}

function keyAnswer(
  provider: StatusProvider,
  value: Record<string, unknown>,
): KeyAnswer | undefined {
  const base = { provider, kind: 'key' } as const
  const fields = ['provider', 'kind', 'outcome']
  const { outcome, version_id, model_count, checked_at, result, saved_at } = value
  if (
    (outcome === 'refused' ||
      outcome === 'version_limit' ||
      outcome === 'is_default' ||
      outcome === 'in_use' ||
      outcome === 'not_owned') &&
    hasExactly(value, fields)
  ) {
    return { ...base, outcome }
  }
  if (outcome === 'versions' && hasExactly(value, [...fields, 'default', 'versions'])) {
    const fact = decodeDefaultFact(value.default)
    const versions = listedVersions(value.versions)
    if (fact && versions) {
      return { ...base, outcome, default: fact, versions }
    }
  }
  if (typeof version_id !== 'string' || !VERSION_ID_PATTERN.test(version_id)) {
    return undefined
  }
  fields.push('version_id')
  if (outcome === 'deleted' && hasExactly(value, fields)) {
    return { ...base, outcome, version_id }
  }
  if (
    outcome === 'held' &&
    hasExactly(value, [...fields, 'model_count', 'checked_at', 'checked']) &&
    value.checked === 'provider' &&
    typeof model_count === 'number' &&
    Number.isSafeInteger(model_count) &&
    model_count >= 0 &&
    timestamp(checked_at)
  ) {
    return { ...base, outcome, version_id, checked_at, checked: 'provider', model_count }
  }
  if (outcome === 'checked' && hasExactly(value, [...fields, 'result', 'checked_at', 'saved_at'])) {
    if (result === 'missing' && checked_at === null && saved_at === null) {
      return { ...base, outcome, version_id, result, checked_at, saved_at }
    }
    if (
      (result === 'accepted' || result === 'refused' || result === 'unavailable') &&
      timestamp(checked_at) &&
      timestamp(saved_at)
    ) {
      return { ...base, outcome, version_id, result, checked_at, saved_at }
    }
  }
  return undefined
}

function claudeAnswer(answer: Record<string, unknown>): SubscriptionAnswer | undefined {
  const outcome = answer.outcome
  const revision = answer.revision
  const validRevision = typeof revision === 'string' && uuid.test(revision)
  const fact = decodeDefaultFact(answer.default)
  if (
    (outcome === 'stale' ||
      outcome === 'refused' ||
      outcome === 'version_limit' ||
      outcome === 'in_use' ||
      outcome === 'is_default' ||
      outcome === 'not_owned') &&
    hasExactly(answer, ['provider', 'outcome'])
  ) {
    return { provider: 'claude', outcome }
  }
  if (
    outcome === 'read' &&
    validRevision &&
    fact &&
    typeof answer.saved === 'boolean' &&
    hasExactly(answer, ['provider', 'outcome', 'saved', 'revision', 'default'])
  ) {
    return { provider: 'claude', outcome, saved: answer.saved, revision, default: fact }
  }
  if (
    (outcome === 'saved' || outcome === 'removed') &&
    validRevision &&
    fact &&
    hasExactly(answer, ['provider', 'outcome', 'revision', 'default'])
  ) {
    return { provider: 'claude', outcome, revision, default: fact }
  }
  const versionId = answer.version_id
  const validVersion = typeof versionId === 'string' && VERSION_ID_PATTERN.test(versionId)
  if (
    outcome === 'deleted' &&
    validVersion &&
    hasExactly(answer, ['provider', 'outcome', 'version_id'])
  ) {
    return { provider: 'claude', outcome, version_id: versionId }
  }
  const count = answer.model_count
  if (
    outcome === 'held' &&
    validVersion &&
    Number.isSafeInteger(count) &&
    (count as number) >= 0 &&
    answer.checked === 'provider' &&
    hasExactly(answer, ['provider', 'outcome', 'version_id', 'model_count', 'checked'])
  ) {
    return {
      provider: 'claude',
      outcome,
      version_id: versionId,
      model_count: count as number,
      checked: 'provider',
    }
  }
  const versions = listedVersions(answer.versions)
  if (
    outcome === 'versions' &&
    answer.kind === 'token' &&
    fact &&
    versions &&
    hasExactly(answer, ['provider', 'outcome', 'kind', 'default', 'versions'])
  ) {
    return { provider: 'claude', outcome, kind: 'token', default: fact, versions }
  }
  return refusal(answer, 'claude')
}

function codexAnswer(answer: Record<string, unknown>): SubscriptionAnswer | undefined {
  const outcome = answer.outcome
  const versionId = answer.version_id
  const validVersion = typeof versionId === 'string' && VERSION_ID_PATTERN.test(versionId)
  if (
    (outcome === 'held' || outcome === 'deleted') &&
    validVersion &&
    hasExactly(answer, ['provider', 'outcome', 'version_id'])
  ) {
    return { provider: 'codex', outcome, version_id: versionId }
  }
  if (
    (outcome === 'version_limit' ||
      outcome === 'in_use' ||
      outcome === 'is_default' ||
      outcome === 'not_owned') &&
    hasExactly(answer, ['provider', 'outcome'])
  ) {
    return { provider: 'codex', outcome }
  }
  const fact = decodeDefaultFact(answer.default)
  const versions = listedVersions(answer.versions)
  if (
    outcome === 'versions' &&
    answer.kind === 'signin' &&
    fact &&
    versions &&
    hasExactly(answer, ['provider', 'outcome', 'kind', 'default', 'versions'])
  ) {
    return { provider: 'codex', outcome, kind: 'signin', default: fact, versions }
  }
  if (
    (outcome === 'connected' || outcome === 'disconnected') &&
    fact &&
    hasExactly(answer, ['provider', 'outcome', 'default'])
  ) {
    return { provider: 'codex', outcome, default: fact }
  }
  if (
    (outcome === 'denied' || outcome === 'expired') &&
    hasExactly(answer, ['provider', 'outcome'])
  ) {
    return { provider: 'codex', outcome }
  }
  if (outcome !== 'pending') {
    return refusal(answer, 'codex')
  }
  const loginId = answer.login_id
  const url = answer.verification_url
  const code = answer.user_code
  if (
    typeof loginId === 'string' &&
    loginIdPattern.test(loginId) &&
    typeof url === 'string' &&
    url.startsWith('https://') &&
    url.length <= 2048 &&
    typeof code === 'string' &&
    code.length > 0 &&
    code.length <= 64 &&
    hasExactly(answer, ['provider', 'outcome', 'login_id', 'verification_url', 'user_code'])
  ) {
    return {
      provider: 'codex',
      outcome,
      login_id: loginId,
      verification_url: url,
      user_code: code,
    }
  }
  return undefined
}

/** Runs one command on this guest. It is never aborted: a sign-in can commit partway through. */
export type CommandRunner = (command: CredentialCommand) => Promise<GuestCommandAnswer>

/** The turn keeper's retire socket (design decision 7): it refuses a version a run's journal names. */
export interface RetireClient {
  retire(versionId: string): Promise<'retired' | 'in_use'>
  release(versionId: string): Promise<void>
}

export interface ClaudeVersionRunnerOptions {
  /** Where the runner's records go; none are kept by default. */
  log?: EventLog
  store: VersionStore
  /** The models-endpoint check, through the Anthropic-only egress. */
  check: (token: string) => Promise<TokenCheck>
  keeper: RetireClient
  now?: () => Date
}

/**
 * The revision today's app reads and saves at, worked out from the store's epoch and generation,
 * so any change of default makes an older revision stale. It is a name-based (version 5 style)
 * UUID, because the app's routes check revisions against the `Id` contract.
 */
export function legacyRevision(state: StoreState) {
  const hex = createHash('sha256').update(`${state.epoch}:${state.generation}`).digest('hex')
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}

/**
 * Deletes a version: verifies default and ownership before retiring in the keeper, then removes
 * and releases. A version a run's journal names is refused (`in_use`), the shared default is
 * refused (`is_default`), and a foreign or unowned version is refused (`not_owned`). When
 * `ownerId` is undefined (startup incomplete-key sweep), ownership is not checked.
 */
export async function deleteVersion(
  options: Pick<ClaudeVersionRunnerOptions, 'store' | 'keeper'>,
  versionId: string,
  ownerId: string | undefined,
): Promise<'deleted' | 'in_use' | 'is_default' | 'not_owned'> {
  const info = await options.store.ownerOf(versionId)
  if (info.isDefault) {
    return 'is_default'
  }
  if (ownerId !== undefined && info.present && info.ownerId !== ownerId) {
    return 'not_owned'
  }
  if ((await options.keeper.retire(versionId)) === 'in_use') {
    return 'in_use'
  }
  const removed = await options.store.remove(versionId, { ownerId })
  if (removed === 'is_default' || removed === 'not_owned') {
    await options.keeper.release(versionId)
    return removed
  }
  await options.keeper.release(versionId)
  return 'deleted'
}

/**
 * Finishes a removal a stopped process or an earlier command recorded, before a change. One the
 * keeper can't answer fails the command, still recorded.
 */
async function resumeChange(options: ClaudeVersionRunnerOptions) {
  await finishRecordedChange(options.store, { keeper: options.keeper })
}

/**
 * Today's save and remove, until PR-D removes them: a save stores the token as a version and makes
 * it the default, a remove moves the default to none. The version replaced is deleted when no
 * turn holds it, since the server's clean-up doesn't exist yet: its removal is recorded in the
 * write that moves the default, so a stopped process finishes it on its next start.
 */
async function legacyChange(
  options: ClaudeVersionRunnerOptions,
  revision: string,
  token: string | null,
): Promise<GuestCommandAnswer> {
  await resumeChange(options)
  const before = await options.store.list()
  if (legacyRevision(before) !== revision) {
    return { provider: 'claude', outcome: 'stale' }
  }
  let replacement: string | null = null
  if (token !== null) {
    replacement = await options.store.createSecret({
      secret: token,
      checked: 'unchecked',
      modelCount: null,
    })
  }
  const after = await options.store.replaceDefault(replacement)
  // The change is made: a removal the keeper can't answer stays recorded for the next change or
  // start, and the answer still reports the save.
  const log = options.log ?? discardLog(systemClock)
  await resumeChange(options).catch((error: unknown) => {
    log.write('claude_replaced_removal_unfinished', { error })
  })
  return {
    provider: 'claude',
    outcome: token === null ? 'removed' : 'saved',
    revision: legacyRevision(after),
    default: defaultOf(after),
  }
}

async function checkToken(
  options: ClaudeVersionRunnerOptions,
  token: string,
  ownerId: string,
): Promise<SubscriptionAnswer> {
  const result = await options.check(token)
  if (result.outcome !== 'accepted') {
    return { provider: 'claude', outcome: result.outcome }
  }
  try {
    const versionId = await options.store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: result.modelCount,
      ownerId,
    })
    return {
      provider: 'claude',
      outcome: 'held',
      version_id: versionId,
      model_count: result.modelCount,
      checked: 'provider',
    }
  } catch (error) {
    if (error instanceof VersionLimitError) {
      return { provider: 'claude', outcome: 'version_limit' }
    }
    throw error
  }
}

async function listVersions(options: ClaudeVersionRunnerOptions): Promise<GuestCommandAnswer> {
  const listed = await options.store.list()
  const now = (options.now ?? (() => new Date()))().getTime()
  return {
    provider: 'claude',
    outcome: 'versions',
    kind: 'token',
    default: defaultOf(listed),
    versions: listed.versions.map((version) => ({
      version_id: version.version_id,
      age_ms: Math.max(0, now - Date.parse(version.created_at)),
      checked: version.checked,
      model_count: version.model_count,
      owner_id: version.owner_id,
    })),
  }
}

/** Claude's commands against its token versions. */
export function claudeVersionRunner(options: ClaudeVersionRunnerOptions): CommandRunner {
  return async (command) => {
    if (isKeyCommand(command) || command.provider !== 'claude') {
      return { provider: 'claude', outcome: 'unavailable' }
    }
    switch (command.action) {
      case 'read': {
        const listed = await options.store.list()
        return {
          provider: 'claude',
          outcome: 'read',
          saved: listed.default !== null,
          revision: legacyRevision(listed),
          default: defaultOf(listed),
        }
      }
      case 'save':
        return legacyChange(options, command.revision, command.token)
      case 'remove':
        return legacyChange(options, command.revision, null)
      case 'recheck': {
        const version_id = command.version_id
        const token = await options.store.readSecret(version_id)
        const result = token ? (await options.check(token)).outcome : 'missing'
        return { provider: 'claude', outcome: 'rechecked', version_id, result }
      }
      case 'check':
        return checkToken(options, command.token, command.owner_id)
      case 'list':
        return listVersions(options)
      case 'delete': {
        await resumeChange(options)
        const outcome = await deleteVersion(options, command.version_id, command.owner_id)
        if (outcome === 'deleted') {
          return { provider: 'claude', outcome, version_id: command.version_id }
        }
        return { provider: 'claude', outcome }
      }
    }
  }
}

/** The sign-in versions store and the account the Codex runner acts through. */
export interface CodexRunnerOptions {
  account: Pick<CodexAccount, 'action' | 'deleteVersion' | 'readVersionStatus'>
  store: VersionStore
  now?: () => Date
}

/** Frames what `CodexAccount.action` returned as the command's answer. */
async function codexActionAnswer(
  result: CodexActionResult,
  store: VersionStore,
): Promise<SubscriptionAnswer> {
  switch (result.state) {
    case 'pending':
      return {
        provider: 'codex',
        outcome: 'pending',
        login_id: result.loginId,
        verification_url: result.verificationUrl,
        user_code: result.userCode,
      }
    case 'held':
      return { provider: 'codex', outcome: 'held', version_id: result.versionId }
    case 'expired':
    case 'version_limit':
      return { provider: 'codex', outcome: result.state }
    case 'disconnected':
      if (result[ENDED_EXPIRED] === true) {
        return { provider: 'codex', outcome: 'expired' }
      }
      return { provider: 'codex', outcome: 'disconnected', default: defaultOf(await store.list()) }
    case 'connected':
      return { provider: 'codex', outcome: 'connected', default: defaultOf(await store.list()) }
    case 'denied':
      return { provider: 'codex', outcome: result.state }
  }
}

async function codexVersions(options: CodexRunnerOptions): Promise<GuestCommandAnswer> {
  const listed = await options.store.list()
  const now = (options.now ?? (() => new Date()))().getTime()
  return {
    provider: 'codex',
    outcome: 'versions',
    kind: 'signin',
    default: defaultOf(listed),
    versions: listed.versions.map((version) => ({
      version_id: version.version_id,
      age_ms: Math.max(0, now - Date.parse(version.created_at)),
      checked: version.checked,
      model_count: version.model_count,
      owner_id: version.owner_id,
    })),
  }
}

/** Codex's commands, through the same account the status read and catalogue use. */
export function codexCommandRunner(options: CodexRunnerOptions): CommandRunner {
  return async (command) => {
    if (isKeyCommand(command) || command.provider !== 'codex') {
      return { provider: 'codex', outcome: 'unavailable' }
    }
    try {
      if (command.action === 'recheck') {
        const version_id = command.version_id
        const read = await options.account.readVersionStatus(true, undefined, version_id)
        if (read.status.state === 'busy' || read.status.state === 'timeout') {
          return { provider: 'codex', outcome: 'unavailable' }
        }
        return {
          provider: 'codex',
          outcome: 'rechecked',
          version_id,
          result: read.versionId === version_id ? 'checking' : 'missing',
        }
      }
      if (command.action === 'list') {
        return await codexVersions(options)
      }
      if (command.action === 'delete') {
        const outcome = await options.account.deleteVersion(command.version_id, command.owner_id)
        if (outcome === 'deleted') {
          return { provider: 'codex', outcome, version_id: command.version_id }
        }
        return { provider: 'codex', outcome }
      }
      const loginId = 'login_id' in command ? command.login_id : undefined
      const ownerId = 'owner_id' in command ? command.owner_id : undefined
      return await codexActionAnswer(
        await options.account.action(command.action, loginId, ownerId),
        options.store,
      )
    } catch {
      // `action` throws when it is busy, the login id doesn't match, or the provider failed.
      return { provider: 'codex', outcome: 'unavailable' }
    }
  }
}

export interface CommandServiceOptions {
  provider: StatusProvider
  /** The guest pairing identity: the coordinator is the TLS server on this connection. */
  pairing: ConnectionOptions
  socketPath: string
  run: CommandRunner
}

/**
 * Listens on a private Unix socket. Each connection is TLS to the paired coordinator. One command
 * runs at a time across every connection; another arriving meanwhile is answered `busy` and is
 * not queued. A closed connection doesn't stop a command already running.
 */
export async function serveCredentialCommands(options: CommandServiceOptions): Promise<Server> {
  const { provider, socketPath } = options
  let running = false
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 })
  await rm(socketPath, { force: true })

  const answer = async (request: Record<string, unknown>): Promise<GuestCommandAnswer> => {
    if (!hasExactly(request, ['credential_command'])) {
      throw new Error('invalid_credential_command')
    }
    const command = credentialCommand(provider, request.credential_command)
    if (running) {
      return { provider, outcome: 'busy' }
    }
    running = true
    try {
      return await options.run(command)
    } catch {
      return { provider, outcome: 'unavailable' }
    } finally {
      running = false
    }
  }

  const server = createServer(
    settled(
      async (connection: Socket) => {
        connection.on('error', () => connection.destroy())
        const socket = connect({
          ...options.pairing,
          socket: connection,
          servername: 'bench-coordinator',
        })
        socket.once('close', () => connection.destroy())
        await once(socket, 'secureConnect')
        socket.on('error', () => socket.destroy())
        const frames = new Frames(socket)
        await frames.send({ ready: COMMAND_PROTOCOL, provider })
        for (;;) {
          const request = await frames.read(COMMAND_FRAME_LIMIT)
          const result = await answer(request)
          await frames.send({ credential_answer: result }, COMMAND_FRAME_LIMIT)
        }
      },
      // A refused peer, a closed connection or a bad request ends that connection only.
      (_error, connection) => connection.destroy(),
    ),
  )
  server.maxConnections = MAX_COMMAND_CONNECTIONS
  server.listen(socketPath)
  await once(server, 'listening')
  return server
}

/**
 * Starts the command endpoint with the guest pairing identity. A container provisioned without
 * that identity serves no command endpoint, and a credential change then reads as unavailable.
 */
export async function startCommandService(
  provider: StatusProvider,
  run: CommandRunner,
  pairDirectory: string,
  socketPath: string,
  log: EventLog = discardLog(systemClock),
) {
  let identity: Awaited<ReturnType<typeof pairing>>
  try {
    identity = await pairing(pairDirectory)
  } catch (error) {
    log.write('credential_commands_unavailable', { error })
    return undefined
  }
  return serveCredentialCommands({ provider, pairing: identity, socketPath, run })
}
