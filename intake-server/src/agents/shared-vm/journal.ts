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

/**
 * The greeting flag and packet field that carry the host's remaining budget to a guest: a guest
 * offers `deadline_ms: true`, and the coordinator then sends the milliseconds its turn has left
 * beside the command. A probe carries the milliseconds left before the earlier of its own deadline
 * and the turn's, which an older guest ignores. The guest counts from its greeting, so transit only shortens the budget.
 */
export const DEADLINE_FIELD = 'deadline_ms'

/**
 * The most a guest lets a failed turn's detail record publish before it reports the turn. On
 * healthy storage publication takes a few milliseconds, so the record is usually on disk before
 * the report and survives the relay's teardown that follows it. The bound keeps slow storage from
 * delaying the report.
 */
export const DETAIL_WRITE_BUDGET_MS = 200

/**
 * Time optional publication leaves before the host's turn deadline and the capture cutoff, for the
 * final frame and the raw-output trailer: twice the coordinator's 500 ms trailer wait
 * (`RAW_OUTPUT_TRAILER_WAIT_MS`). It bounds what publication can take from them; whether both
 * frames then arrive in time still depends on the transport.
 */
export const DETAIL_REPORT_RESERVE_MS = 1000

/** The most a probe or a replayed command reads a complete entry's detail record. */
export const DETAIL_READ_BUDGET_MS = 200

/**
 * Time kept back before the host's deadline for sending a probe answer or a replayed final frame,
 * one frame of under 5 KiB over the relay: far above a local write, with room for a loaded VM.
 */
export const DETAIL_ANSWER_RESERVE_MS = 250

/**
 * The one deadline, on the `performance.now()` clock, of optional detail I/O starting at `start`:
 * `cap` after it, and no later than any of `limits` (an undefined limit doesn't bound it). It is
 * computed once; every timer and acceptance check for that I/O uses it, so a pause between
 * reading the clock and arming a timer only shortens the wait.
 */
export function detailDeadline(start: number, cap: number, ...limits: (number | undefined)[]) {
  return Math.min(start + cap, ...limits.map((limit) => limit ?? Infinity))
}

/** The file operations a journal uses, injectable so a test can fail any step. */
export type JournalFiles = Pick<typeof fileSystem, 'open' | 'rename' | 'unlink'>

/**
 * Why a detail record can't be used: too large, not a digest line and an object line, another
 * command's, unreadable, or not read within `DETAIL_READ_BUDGET_MS`.
 */
export type UnusableRecord = 'oversized' | 'malformed' | 'other_command' | 'unreadable' | 'late'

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
  /**
   * When a replayed command's record read must have ended, on the `performance.now()` clock; a
   * read gets no more than `DETAIL_READ_BUDGET_MS` either way. Absent means that cap alone.
   */
  readBy?: number
}

/** A step of publishing a detail record, named in `journal_detail_unavailable`. */
type DetailStep =
  'setup' | 'oversized' | 'create' | 'write' | 'sync' | 'close' | 'rename' | 'directory_sync'

/** Creates `path` exclusively with `text`, synced with its directory before this resolves. */
export async function writeNewDurably(path: string, text: string) {
  const file = await fileSystem.open(path, 'wx', 0o600)
  try {
    await file.writeFile(text)
    await file.sync()
  } finally {
    await file.close()
  }
  await syncDirectory(fileSystem, dirname(path))
}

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
  digest: string,
  files: JournalFiles,
): Promise<TurnOutcome> {
  const entry = entryState(await readText(files, path), digest)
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
  options: Pick<JournalOptions, 'envelope' | 'files' | 'signal' | 'readBy'> = {},
): Promise<TurnEnd> {
  const files = options.files ?? fileSystem
  const digest = commandDigest(command)
  const outcome = await recordedOutcome(path, digest, files)
  return endWithDetail(path, digest, outcome, files, options)
}

export interface AwaitOptions extends Pick<JournalOptions, 'envelope' | 'files' | 'readBy'> {
  /** Ends the wait for an entry still being written; the entry then requires reconciliation. */
  signal: AbortSignal
  /**
   * When the wait ends, on the `performance.now()` clock, as `signal` also does once its timer
   * runs. Absent means `signal` alone ends it.
   */
  waitBy?: number
}

/**
 * The probe's read: like `recordedEnd`, but an entry this command's guest is still completing is
 * read again until it completes. The whole wait, every poll and every open, read and close of the
 * entry, is one task raced against `waitBy` and `signal` (`settledBy`), so the probe settles by
 * its deadline whatever step stalls. It answers only an entry it validated as complete before
 * the wait ended, and reads that entry's record only until then; another command's entry, or
 * none validated in time, requires reconciliation. It never writes.
 */
export async function awaitRecordedEnd(
  path: string,
  command: Record<string, unknown>,
  options: AwaitOptions,
): Promise<TurnEnd> {
  const files = options.files ?? fileSystem
  const digest = commandDigest(command)
  const deadline = options.waitBy ?? Infinity
  const waited = await settledBy(
    entryWait(files, path, digest, deadline, options.signal),
    deadline,
    options.signal,
  )
  if (!waited.settled) {
    throw reconciliationRequired()
  }
  const found = waited.value
  if (found.kind === 'failed') {
    throw found.error
  }
  if (found.kind !== 'complete') {
    throw reconciliationRequired()
  }
  return endWithDetail(path, digest, found.outcome, files, options)
}

/**
 * Reads the entry until it is complete or another command's, or until the wait ends. It never
 * rejects, since a wait that lost its race keeps running unobserved: a failed read is returned.
 * An ended wait starts no further read; a read in flight still closes its handle.
 */
async function entryWait(
  files: JournalFiles,
  path: string,
  digest: string,
  deadline: number,
  signal: AbortSignal,
): Promise<
  | { kind: 'complete'; outcome: TurnOutcome }
  | { kind: 'conflict' | 'ended' }
  | { kind: 'failed'; error: unknown }
> {
  try {
    while (!overdue(deadline, signal)) {
      const entry = entryState(await readText(files, path), digest)
      if (entry.kind !== 'incomplete') {
        return entry
      }
      await delay(ENTRY_POLL_MS, undefined, { signal }).catch(() => {})
    }
    return { kind: 'ended' }
  } catch (error) {
    return { kind: 'failed', error }
  }
}

/**
 * A complete entry's end. The record is optional: it is read only while time is left before
 * `readBy` and a probe's `waitBy`, for at most `DETAIL_READ_BUDGET_MS`, and until `signal` ends,
 * all as one deadline. A read with no time left isn't started; one that runs out is dropped as
 * `late`. Either way the answer is the outcome alone, and a late read still closes its handle.
 */
async function endWithDetail(
  path: string,
  digest: string,
  outcome: TurnOutcome,
  files: JournalFiles,
  options: Pick<JournalOptions, 'envelope' | 'signal' | 'readBy'> & Pick<AwaitOptions, 'waitBy'>,
): Promise<TurnEnd> {
  const envelope = options.envelope
  if (outcome === 'done' || !envelope) {
    return { outcome }
  }
  const start = performance.now()
  const deadline = detailDeadline(start, DETAIL_READ_BUDGET_MS, options.readBy, options.waitBy)
  // No time left starts no read, and logs nothing.
  if (deadline <= start || options.signal?.aborted) {
    return { outcome }
  }
  const read = await settledBy(boundedRecord(files, detailPath(path)), deadline, options.signal)
  if (!read.settled) {
    envelope.dropRecord('late')
    return { outcome }
  }
  // Parsed, decoded and accepted in one synchronous run, using the digest the entry was
  // validated with; the deadline and signal are checked where the fields are accepted.
  const fields = recordedDetail(read.value, digest, envelope)
  const end = fields ? envelope.read(outcome, fields) : { outcome }
  if (overdue(deadline, options.signal)) {
    envelope.dropRecord('late')
    return { outcome }
  }
  return end
}

/** The fields of an entry's detail record, or undefined when it has none it can use. */
function recordedDetail(record: RecordRead, digest: string, envelope: JournalEnvelope) {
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
 * Whether a bounded wait or read has ended: its `deadline` (on the `performance.now()` clock) has
 * passed, or its `signal` has ended. Checked where a result is accepted, in the same synchronous
 * run, since I/O can finish after its deadline yet before the overdue timer runs.
 */
function overdue(deadline: number | undefined, signal?: AbortSignal) {
  return (deadline !== undefined && performance.now() >= deadline) || signal?.aborted === true
}

/**
 * Waits for `task` until `deadline` (on the `performance.now()` clock) or until `signal` ends, and
 * keeps its value only if, once it settles, neither has passed: a task can finish after its
 * deadline yet before the overdue timer runs. No time left arms no timer. A task still running
 * afterwards keeps running; it must not reject, since nothing observes it.
 */
export async function settledBy<Value>(
  task: Promise<Value>,
  deadline: number,
  signal?: AbortSignal,
): Promise<{ settled: true; value: Value } | { settled: false }> {
  const ms = deadline - performance.now()
  if (ms <= 0 || signal?.aborted) {
    return { settled: false }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const given = new Promise<{ settled: false }>((resolve) => {
    onAbort = () => resolve({ settled: false })
    signal?.addEventListener('abort', onAbort, { once: true })
    // An unbounded deadline arms no timer: only `signal` ends the wait.
    if (ms === Infinity) {
      return
    }
    // A pause between reading the clock and arming the timer must not carry it past the deadline.
    // A spent deadline settles at once. Otherwise a slip of a millisecond or more re-arms the
    // timer for what is left; a smaller slip is left to the live timer, which can then fire up to
    // a millisecond past the deadline, below a timer's own granularity. A result in that
    // millisecond is still refused, since acceptance checks the deadline itself.
    let armedFor = ms
    timer = setTimeout(() => resolve({ settled: false }), armedFor)
    for (;;) {
      const left = deadline - performance.now()
      if (left <= 0) {
        clearTimeout(timer)
        resolve({ settled: false })
        break
      }
      if (left >= armedFor - 1) {
        break
      }
      clearTimeout(timer)
      armedFor = left
      timer = setTimeout(() => resolve({ settled: false }), armedFor)
    }
  })
  try {
    const result = await Promise.race([
      task.then((value) => ({ settled: true as const, value })),
      given,
    ])
    return result.settled && !overdue(deadline, signal) ? result : { settled: false }
  } finally {
    clearTimeout(timer)
    if (onAbort) {
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

/**
 * Runs a turn at most once for its exact command. The entry's digest is synced before any
 * provider effect, and the turn's outcome line completes it. This resolves once the entry is
 * complete, with the publication of a failed turn's detail record already started; the caller
 * decides how long to give it (`DETAIL_WRITE_BUDGET_MS`). A partial entry requires
 * reconciliation. A command that finds its entry gets the recorded end without running again.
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
    () => recordedOutcome(path, commandDigest(command), files),
  )
  return result
}

/**
 * The journal's one write path. `execute`'s result is awaited directly and the abort checked
 * straight after, then the outcome line is submitted at once: a guest torn down after the check
 * (once a tool turn's connection closes, the turn keeper force-removes its supervisor: `relay.mjs`
 * `stopGuest`, `keeper.mjs` `removeContainers`) has already started the write that completes the entry. The detail record's
 * publication starts straight after the outcome line is synced, so losing the guest during it
 * loses the detail, never the outcome. It resolves without waiting for that publication, which it
 * returns with its failures already handled.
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
  let detail = Promise.resolve()
  try {
    await file.writeFile(digest + '\n')
    await file.sync()
    await syncDirectory(files, dirname(path))
    result = await execute()
    options.signal?.throwIfAborted()
    const end = endOf(result)
    await file.writeFile(end.outcome + '\n')
    await file.sync()
    // The detail takes no signal, and a failure in it doesn't fail the completed entry.
    const fields = options.envelope?.detail(end)
    if (fields) {
      const record = digest + '\n' + JSON.stringify(fields) + '\n'
      detail = publishDetail(files, path, record).catch(() => detailUnavailable('setup'))
    }
  } finally {
    await file.close()
  }
  return { result, detail }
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
