import { CLAUDE_API_KEY_PATTERN, OPENAI_API_KEY_PATTERN } from '@invimport/contracts'
import { clock } from '#/time/clock.ts'
import { registerSecret } from '#/redaction/secrets.ts'
// The paired command endpoint manages token, sign-in and API-key versions. Like the status endpoint, only the paired coordinator can connect, and it
// needs no management key. It is a socket of its own, so the status socket keeps no action.
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { once } from 'node:events'
import { createServer, type Server, type Socket } from 'node:net'
import { connect, type ConnectionOptions } from 'node:tls'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { settled } from '#/events/settled.ts'
import type { CodexAccount, CodexActionResult } from './codex-login.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import {
  decodeDefaultFact,
  defaultOf,
  OWNER_ID_PATTERN,
  VERSION_ID_PATTERN,
  VersionLimitError,
  type CheckedBy,
  type DefaultFact,
  type VersionStore,
} from './credential-versions.ts'
import type { TokenCheck } from './claude-token-check.ts'
import { log } from '#/events/log.ts'
import { CATALOG_FRAME_BYTES } from '#/agents/shared-vm/model-catalog.ts'
import { claudeApiModels } from '#/agents/model-catalog/normalise.ts'
import { trimModelsPage } from './credential-catalog.ts'

export const COMMAND_PROTOCOL = 'bench-credential-command/4'
/** Earlier guests' greetings, recognised so this worker can answer them as outdated. */
export const LEGACY_COMMAND_PROTOCOLS = [
  'bench-credential-command/1',
  'bench-credential-command/2',
  'bench-credential-command/3',
] as const
/** Beside the status socket, in the credential container's private `/tmp`. */
export const COMMAND_SOCKET = '/tmp/bench-status/command.sock'
/** Room for a Claude token of the longest accepted shape. */
export const COMMAND_FRAME_LIMIT = 8192
/** An answer may carry a check's model list, so it has the catalogue's room. */
export const COMMAND_ANSWER_LIMIT = CATALOG_FRAME_BYTES
/** Kept for an answer's other fields and the frame's own wrapping. */
const ANSWER_FIELDS_BYTES = 1024

/**
 * A check's models pages as a catalogue read would send them, or null when the normaliser
 * refuses them or they would not fit the answer; the check holds the credential either way.
 */
export function listedPages(pages: unknown[]): unknown[] | null {
  const trimmed = pages.map(trimModelsPage)
  try {
    claudeApiModels(trimmed)
  } catch {
    return null
  }
  const bytes = Buffer.byteLength(JSON.stringify(trimmed))
  return bytes <= COMMAND_ANSWER_LIMIT - ANSWER_FIELDS_BYTES ? trimmed : null
}

/**
 * A held check's list: the guest sends its pages (`models_pages`); the worker stores them and
 * tells the API only whether it did (`listed`), since its reply is too small for a list.
 */
export type CheckList = { models_pages: unknown[] | null } | { listed: boolean }

/** The held answer's list field and its value, or undefined when it has neither or both. */
function checkList(value: Record<string, unknown>): [string, CheckList] | undefined {
  const pages = value.models_pages
  if ('models_pages' in value && !('listed' in value)) {
    return pages === null || Array.isArray(pages)
      ? ['models_pages', { models_pages: pages as unknown[] | null }]
      : undefined
  }
  if ('listed' in value && !('models_pages' in value) && typeof value.listed === 'boolean') {
    return ['listed', { listed: value.listed }]
  }
  return undefined
}

/** The relay's connection, with room for one reconnect. */
const MAX_COMMAND_CONNECTIONS = 2

/** The token shape the guest accepts, as the dialog checks it. API keys are refused. */
export const CLAUDE_TOKEN_PATTERN = /^sk-ant-oat01-[A-Za-z0-9_-]{10,2048}$/
const loginIdPattern = /^[a-fA-F0-9-]{36}$/
/** The key shapes the guest accepts: the contract's, as the dialog checks them. */
const CLAUDE_API_KEY = new RegExp(CLAUDE_API_KEY_PATTERN)
const OPENAI_API_KEY = new RegExp(OPENAI_API_KEY_PATTERN)

export type ClaudeCommand =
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

export type CodexCommand =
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
  | ({
      outcome: 'held'
      version_id: string
      checked_at: string
      checked: 'provider'
      model_count: number
    } & CheckList)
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
 * The guest's answer. Codex's hold flow answers what `CodexAccount.action` returned. `busy` means
 * another command is running here.
 */
export type GuestCommandAnswer = KeyAnswer | SubscriptionAnswer
type SubscriptionAnswer =
  | {
      provider: StatusProvider
      outcome: 'rechecked'
      version_id: string
      result: KeyResult | 'checking'
    }
  | ({
      provider: 'claude'
      outcome: 'held'
      version_id: string
      model_count: number
      checked: 'provider'
    } & CheckList)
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
  | { provider: 'codex'; outcome: 'disconnected'; default: DefaultFact }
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
  // No login of that ID is pending: it expired, or this database replaced it.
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
    const pattern = provider === 'claude' ? CLAUDE_API_KEY : OPENAI_API_KEY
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

/** Claude's commands: check a token into a held version, list versions, delete one. */
function claudeCommand(command: Record<string, unknown>): ClaudeCommand | undefined {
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

/** Codex's commands: the sign-in hold flow, list and delete. */
function codexCommand(command: Record<string, unknown>): CodexCommand | undefined {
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
  const list = outcome === 'held' ? checkList(value) : undefined
  if (
    list &&
    hasExactly(value, [...fields, 'model_count', 'checked_at', 'checked', list[0]]) &&
    value.checked === 'provider' &&
    typeof model_count === 'number' &&
    Number.isSafeInteger(model_count) &&
    model_count >= 0 &&
    timestamp(checked_at)
  ) {
    return {
      ...base,
      outcome: 'held',
      version_id,
      checked_at: checked_at as string,
      checked: 'provider',
      model_count,
      ...list[1],
    }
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
  const fact = decodeDefaultFact(answer.default)
  if (
    (outcome === 'refused' ||
      outcome === 'version_limit' ||
      outcome === 'in_use' ||
      outcome === 'is_default' ||
      outcome === 'not_owned') &&
    hasExactly(answer, ['provider', 'outcome'])
  ) {
    return { provider: 'claude', outcome }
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
  const list = outcome === 'held' ? checkList(answer) : undefined
  if (
    list &&
    validVersion &&
    Number.isSafeInteger(count) &&
    (count as number) >= 0 &&
    answer.checked === 'provider' &&
    hasExactly(answer, ['provider', 'outcome', 'version_id', 'model_count', 'checked', list[0]])
  ) {
    return {
      provider: 'claude',
      outcome: 'held',
      version_id: versionId,
      model_count: count as number,
      checked: 'provider',
      ...list[1],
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
    outcome === 'disconnected' &&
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
  store: VersionStore
  /** The models-endpoint check, through the Anthropic-only egress. */
  check: (token: string) => Promise<TokenCheck>
  keeper: RetireClient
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
      models_pages: listedPages(result.pages),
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
  const now = clock.wallNow().getTime()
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
      return { provider: 'codex', outcome: 'disconnected', default: defaultOf(await store.list()) }
    case 'denied':
      return { provider: 'codex', outcome: result.state }
  }
}

async function codexVersions(options: CodexRunnerOptions): Promise<GuestCommandAnswer> {
  const listed = await options.store.list()
  const now = clock.wallNow().getTime()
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
      return await codexActionAnswer(
        await options.account.action(command.action, loginId, command.owner_id),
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
          await frames.send({ credential_answer: result }, COMMAND_ANSWER_LIMIT)
        }
      },
      // A refused peer, a closed connection or a bad request ends that connection only.
      // TODO(#1067): a command this guest cannot parse gets no answer, so a host ahead of it can't say it is outdated.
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
) {
  let identity: Awaited<ReturnType<typeof pairing>>
  try {
    identity = await pairing(pairDirectory)
  } catch (error) {
    log.warn({ event: 'credential_commands_unavailable', error })
    return undefined
  }
  return serveCredentialCommands({ provider, pairing: identity, socketPath, run })
}
