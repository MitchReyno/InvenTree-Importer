import { createHash, randomBytes } from 'node:crypto'
import * as fileSystem from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
// Types only: the deployment scripts load this file with Node's type stripping, which the
// codec's imports don't support, so the codec's journal envelope is passed in.
import type { TurnEnd } from './turn-end.ts'

/** Tool-policy refusals keep their own codes through the bridge, so the operator sees why. */
export const REFUSAL_OUTCOMES = ['agent_tool_refused', 'agent_policy_refused'] as const

export const TURN_OUTCOMES = [
  'done',
  'agent_login_required',
  'agent_turn_failed',
  'resume_unavailable',
  ...REFUSAL_OUTCOMES,
] as const

export type TurnOutcome = (typeof TURN_OUTCOMES)[number]

/** A refusal code the bridge carries as itself, or undefined for any other value. */
export function refusalOutcome(value: unknown): (typeof REFUSAL_OUTCOMES)[number] | undefined {
  return REFUSAL_OUTCOMES.find((outcome) => outcome === value)
}

/**
 * The largest detail record a guest writes or reads beside a journal entry. It holds a digest and
 * a code with a provider error's three short values, so anything larger is not a guest's record.
 */
export const MAX_JOURNAL_DETAIL_BYTES = 4096

/** How often a probe reads an entry its guest is still completing. */
const ENTRY_POLL_MS = 100

/** The file operations a journal uses, injectable so a test can fail any step. */
export type JournalFiles = Pick<typeof fileSystem, 'open' | 'rename' | 'unlink'>

/**
 * Why a detail record can't be used: too large, not a digest line and an object line, another
 * command's, or unreadable.
 */
export type UnusableRecord = 'oversized' | 'malformed' | 'other_command' | 'unreadable'

/** The turn-end codec's rules for a detail record's fields (`journalEnvelope` in `turn-end.ts`). */
export interface JournalEnvelope {
  /** The fields to record beside a turn's outcome, or undefined when it has none. */
  detail: (end: TurnEnd) => Record<string, unknown> | undefined
  /** The turn end an entry's outcome and its record's fields stand for. */
  read: (outcome: TurnOutcome, fields: Record<string, unknown>) => TurnEnd
  /** Reports a record that can't be used. */
  dropRecord: (reason: UnusableRecord) => void
}

export interface JournalOptions {
  /** Checked once after the turn runs; an aborted turn's entry is left for reconciliation. */
  signal?: AbortSignal
  /** Without one, an entry is written and read with its outcome alone. */
  envelope?: JournalEnvelope
  files?: JournalFiles
}

/** A step of publishing a detail record, named in `journal_detail_unavailable`. */
type DetailStep = 'oversized' | 'create' | 'write' | 'sync' | 'close' | 'rename' | 'directory_sync'

export function commandDigest(command: Record<string, unknown>) {
  return createHash('sha256').update(JSON.stringify(command)).digest('hex')
}

/** Where a journal entry's detail record lives once published. Readers open only this name. */
function detailPath(path: string) {
  return path + '.detail'
}

async function readText(files: JournalFiles, path: string) {
  const handle = await files.open(path, 'r')
  try {
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}

async function syncDirectory(files: JournalFiles, path: string) {
  const directory = await files.open(path, 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

/**
 * What a journal entry says for one command: its outcome, that it is still being written (a proper
 * prefix of the command's complete entry), or that it can't settle this command.
 */
type EntryState =
  { kind: 'complete'; outcome: TurnOutcome } | { kind: 'incomplete' } | { kind: 'conflict' }

function entryState(text: string, digest: string): EntryState {
  let prefix = false
  for (const outcome of TURN_OUTCOMES) {
    const complete = digest + '\n' + outcome + '\n'
    if (text === complete) {
      return { kind: 'complete', outcome }
    }
    if (complete.startsWith(text)) {
      prefix = true
    }
  }
  return prefix ? { kind: 'incomplete' } : { kind: 'conflict' }
}

function reconciliationRequired() {
  return new Error('turn_requires_reconciliation')
}

// A probe may observe completed work but must never create a journal or run a turn.
async function recordedOutcome(
  path: string,
  command: Record<string, unknown>,
  files: JournalFiles,
): Promise<TurnOutcome> {
  const entry = entryState(await readText(files, path), commandDigest(command))
  if (entry.kind !== 'complete') {
    throw reconciliationRequired()
  }
  return entry.outcome
}

/**
 * A complete entry's turn end: its outcome and, for a failure, the detail record beside it when
 * that is this entry's valid record. A missing record gives the outcome alone, silently, since
 * older guests, failed detail writes and a guest still publishing it after the outcome leave none.
 * The record is read only once the entry is complete.
 */
export async function recordedEnd(
  path: string,
  command: Record<string, unknown>,
  options: Pick<JournalOptions, 'envelope' | 'files'> = {},
): Promise<TurnEnd> {
  const files = options.files ?? fileSystem
  const outcome = await recordedOutcome(path, command, files)
  return endWithDetail(path, command, outcome, files, options.envelope)
}

export interface AwaitOptions extends Pick<JournalOptions, 'envelope' | 'files'> {
  /** Ends the wait for an entry still being written; the entry then requires reconciliation. */
  signal: AbortSignal
  /** How long to wait between reads of an entry still being written. */
  pollMs?: number
}

/**
 * The probe's read: like `recordedEnd`, but an entry this command's guest is still completing is
 * read again until it completes or `signal` ends the wait. Another command's entry, or one still
 * incomplete when the wait ends, requires reconciliation. It never writes.
 */
export async function awaitRecordedEnd(
  path: string,
  command: Record<string, unknown>,
  options: AwaitOptions,
): Promise<TurnEnd> {
  const files = options.files ?? fileSystem
  const digest = commandDigest(command)
  for (;;) {
    const entry = entryState(await readText(files, path), digest)
    if (entry.kind === 'complete') {
      return endWithDetail(path, command, entry.outcome, files, options.envelope)
    }
    if (entry.kind === 'conflict' || options.signal.aborted) {
      throw reconciliationRequired()
    }
    // An ended wait still reads the entry once more before giving up.
    await delay(options.pollMs ?? ENTRY_POLL_MS, undefined, { signal: options.signal }).catch(
      () => {},
    )
  }
}

async function endWithDetail(
  path: string,
  command: Record<string, unknown>,
  outcome: TurnOutcome,
  files: JournalFiles,
  envelope: JournalEnvelope | undefined,
): Promise<TurnEnd> {
  if (outcome === 'done' || !envelope) {
    return { outcome }
  }
  const fields = await recordedDetail(path, commandDigest(command), files, envelope)
  if (!fields) {
    return { outcome }
  }
  return envelope.read(outcome, fields)
}

/** The fields of an entry's detail record, or undefined when it has none it can use. */
async function recordedDetail(
  path: string,
  digest: string,
  files: JournalFiles,
  envelope: JournalEnvelope,
) {
  const record = await boundedRecord(files, detailPath(path))
  if (record.kind === 'missing') {
    return undefined
  }
  if (record.kind === 'unusable') {
    envelope.dropRecord(record.reason)
    return undefined
  }
  const [line, json, rest, ...extra] = record.text.split('\n')
  if (rest !== '' || extra.length > 0) {
    envelope.dropRecord('malformed')
    return undefined
  }
  if (line !== digest) {
    envelope.dropRecord('other_command')
    return undefined
  }
  let fields: unknown
  try {
    fields = JSON.parse(json)
  } catch {
    envelope.dropRecord('malformed')
    return undefined
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    envelope.dropRecord('malformed')
    return undefined
  }
  return fields as Record<string, unknown>
}

type RecordRead =
  | { kind: 'text'; text: string }
  | { kind: 'missing' }
  | { kind: 'unusable'; reason: UnusableRecord }

/**
 * A detail record's text within the bound, or that there is none, or why it can't be read. At
 * most one byte past the bound is read, so a record that grows while it is read is still refused.
 */
async function boundedRecord(files: JournalFiles, path: string): Promise<RecordRead> {
  let handle: fileSystem.FileHandle
  try {
    handle = await files.open(path, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'missing' }
    }
    return { kind: 'unusable', reason: 'unreadable' }
  }
  const read = await readUpTo(handle, MAX_JOURNAL_DETAIL_BYTES + 1).catch(() => undefined)
  // A failed close loses the record, not the entry's outcome.
  const closed = await handle.close().then(
    () => true,
    () => false,
  )
  if (!read || !closed) {
    return { kind: 'unusable', reason: 'unreadable' }
  }
  if (read.length > MAX_JOURNAL_DETAIL_BYTES) {
    return { kind: 'unusable', reason: 'oversized' }
  }
  return { kind: 'text', text: read.toString('utf8') }
}

/** The file's first `limit` bytes, or all of it when shorter. */
async function readUpTo(handle: fileSystem.FileHandle, limit: number) {
  const buffer = Buffer.alloc(limit)
  let length = 0
  while (length < limit) {
    const { bytesRead } = await handle.read(buffer, length, limit - length, length)
    if (bytesRead === 0) {
      break
    }
    length += bytesRead
  }
  return buffer.subarray(0, length)
}

/** A committed turn's end, and the publication of its detail record, which never rejects. */
export type CommittedTurn = { end: TurnEnd; detail: Promise<void> }

/**
 * Runs a turn at most once for its exact command. The entry's digest is synced before any
 * provider effect, and the turn's outcome line completes it. This resolves once the entry is
 * complete; a failed turn's detail record is then published, best effort, so a caller can
 * report the end without waiting on it. A partial entry requires reconciliation. A command that
 * finds its entry gets the recorded end without running again.
 */
export async function commitTurnEnd(
  path: string,
  command: Record<string, unknown>,
  execute: () => Promise<TurnEnd>,
  options: JournalOptions = {},
): Promise<CommittedTurn> {
  const { result, detail } = await journalEntry(
    path,
    command,
    execute,
    (end) => end,
    options,
    () => recordedEnd(path, command, options),
  )
  return { end: result, detail }
}

/** `commitTurnEnd`, resolving once the detail record's publication has finished too. */
export async function journalTurnEnd(
  path: string,
  command: Record<string, unknown>,
  execute: () => Promise<TurnEnd>,
  options: JournalOptions = {},
): Promise<TurnEnd> {
  const { end, detail } = await commitTurnEnd(path, command, execute, options)
  await detail
  return end
}

/**
 * The outcome-only form, which neither writes nor reads a detail record. The deployment
 * qualification scripts call it against older and newer runner images alike.
 */
export async function journalTurn(
  path: string,
  command: Record<string, unknown>,
  execute: () => Promise<TurnOutcome>,
  signal?: AbortSignal,
): Promise<TurnOutcome> {
  const files = fileSystem
  const { result } = await journalEntry(
    path,
    command,
    execute,
    (outcome) => ({ outcome }),
    { signal, files },
    () => recordedOutcome(path, command, files),
  )
  return result
}

/**
 * The journal's one write path. `execute`'s result is awaited directly and the abort checked
 * straight after, then the outcome line is submitted at once: a guest torn down after the check
 * (a relay removes a tool supervisor as soon as its connection closes, `relay.mjs`
 * `stopGuest`) has already started the write that completes the entry. Only then does the detail
 * record's publication start, so losing the guest during it loses the detail, never the
 * outcome. It resolves without waiting for that publication, which it returns.
 */
async function journalEntry<Result>(
  path: string,
  command: Record<string, unknown>,
  execute: () => Promise<Result>,
  endOf: (result: Result) => TurnEnd,
  options: JournalOptions,
  recorded: () => Promise<Result>,
): Promise<{ result: Result; detail: Promise<void> }> {
  const files = options.files ?? fileSystem
  const digest = commandDigest(command)
  const file = await files.open(path, 'wx', 0o600).catch((error) => {
    if (error.code !== 'EEXIST') {
      throw error
    }
    return undefined
  })
  if (!file) {
    return { result: await recorded(), detail: Promise.resolve() }
  }
  let result: Result
  let end: TurnEnd
  try {
    await file.writeFile(digest + '\n')
    await file.sync()
    await syncDirectory(files, dirname(path))
    result = await execute()
    options.signal?.throwIfAborted()
    end = endOf(result)
    await file.writeFile(end.outcome + '\n')
    await file.sync()
  } finally {
    await file.close()
  }
  // The detail takes no signal, and a failure in it doesn't fail the completed entry.
  const detail = options.envelope?.detail(end)
  return {
    result,
    detail: detail
      ? publishDetail(files, path, digest + '\n' + JSON.stringify(detail) + '\n')
      : Promise.resolve(),
  }
}

/**
 * Publishes a detail record under its final name only once its bytes are synced: a temporary
 * file, written and synced, then renamed, then the directory synced. Any failed step logs
 * `journal_detail_unavailable`; the entry is already complete, and recovers its outcome alone
 * unless a record survives at the final name.
 */
async function publishDetail(files: JournalFiles, path: string, record: string) {
  if (Buffer.byteLength(record) > MAX_JOURNAL_DETAIL_BYTES) {
    detailUnavailable('oversized')
    return
  }
  const final = detailPath(path)
  const temporary = final + '.tmp-' + randomBytes(8).toString('hex')
  const written = await writeSynced(files, temporary, record)
  if (written !== 'synced') {
    detailUnavailable(written)
    await removeQuietly(files, temporary)
    return
  }
  try {
    await files.rename(temporary, final)
  } catch {
    detailUnavailable('rename')
    await removeQuietly(files, temporary)
    return
  }
  try {
    await syncDirectory(files, dirname(path))
  } catch {
    // The name may not survive a crash, so the guest gives up the record. Whether the removal
    // takes effect is unconfirmed too; a later read uses whatever is at the final name.
    detailUnavailable('directory_sync')
    await removeQuietly(files, final)
    await syncDirectory(files, dirname(path)).catch(() => {})
  }
}

/** Writes and syncs a new file, returning `synced` or the step that failed. */
async function writeSynced(
  files: JournalFiles,
  path: string,
  bytes: string,
): Promise<'synced' | DetailStep> {
  let handle: fileSystem.FileHandle
  try {
    handle = await files.open(path, 'wx', 0o600)
  } catch {
    return 'create'
  }
  let step: DetailStep = 'write'
  try {
    await handle.writeFile(bytes)
    step = 'sync'
    await handle.sync()
    step = 'close'
    await handle.close()
    return 'synced'
  } catch {
    if (step !== 'close') {
      await handle.close().catch(() => {})
    }
    return step
  }
}

async function removeQuietly(files: JournalFiles, path: string) {
  await files.unlink(path).catch(() => {})
}

/** Logs that a turn's detail record wasn't published, with the step that failed. */
function detailUnavailable(reason: DetailStep) {
  process.stderr.write(JSON.stringify({ event: 'journal_detail_unavailable', reason }) + '\n')
}
