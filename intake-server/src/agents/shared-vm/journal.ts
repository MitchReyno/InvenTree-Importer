import { createHash, randomBytes } from 'node:crypto'
import * as fileSystem from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  journalDetail,
  logDrop,
  readJournalDetail,
  TURN_OUTCOMES,
  type FieldDrop,
  type Provider,
  type TurnEnd,
  type TurnOutcome,
} from './turn-end.ts'

/**
 * The largest detail record a guest writes or reads beside a journal entry. It holds a digest and
 * a code with a provider error's three short values, so anything larger is not a guest's record.
 */
export const MAX_JOURNAL_DETAIL_BYTES = 4096

/** The file operations a journal uses, injectable so a test can fail any step. */
export type JournalFiles = Pick<typeof fileSystem, 'open' | 'rename' | 'unlink'>

export interface JournalOptions {
  /** Checked once after the turn runs; an aborted turn's entry is left for reconciliation. */
  signal?: AbortSignal
  /** The provider of the turn's route, which a recorded provider error is checked against. */
  provider?: Provider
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

// A probe may observe completed work but must never create a journal or run a turn.
async function recordedOutcome(
  path: string,
  command: Record<string, unknown>,
  files: JournalFiles,
): Promise<TurnOutcome> {
  const digest = commandDigest(command)
  const recorded = await readText(files, path)
  for (const outcome of TURN_OUTCOMES) {
    if (recorded === digest + '\n' + outcome + '\n') {
      return outcome
    }
  }
  throw new Error('turn_requires_reconciliation')
}

/**
 * A complete entry's turn end: its outcome and, for a failure, the detail record beside it when
 * that is this entry's valid record. A missing record gives the outcome alone, silently, since
 * older guests and failed detail writes leave none.
 */
export async function recordedEnd(
  path: string,
  command: Record<string, unknown>,
  options: Pick<JournalOptions, 'provider' | 'files'> = {},
): Promise<TurnEnd> {
  const files = options.files ?? fileSystem
  const outcome = await recordedOutcome(path, command, files)
  if (outcome === 'done') {
    return { outcome }
  }
  const fields = await recordedDetail(path, commandDigest(command), files)
  if (!fields) {
    return { outcome }
  }
  return readJournalDetail(outcome, fields, options.provider)
}

/** The fields of an entry's detail record, or undefined when it has none it can use. */
async function recordedDetail(path: string, digest: string, files: JournalFiles) {
  const record = await boundedRecord(files, detailPath(path))
  if (record === undefined) {
    return undefined
  }
  const [line, json, rest, ...extra] = record.split('\n')
  if (rest !== '' || extra.length > 0) {
    return droppedDetail('malformed')
  }
  if (line !== digest) {
    return droppedDetail('other_command')
  }
  let fields: unknown
  try {
    fields = JSON.parse(json)
  } catch {
    return droppedDetail('malformed')
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return droppedDetail('malformed')
  }
  return fields as Record<string, unknown>
}

/**
 * A detail record's text, or undefined when there is none or it can't be read within the bound;
 * only a missing record is not logged.
 */
async function boundedRecord(files: JournalFiles, path: string): Promise<string | undefined> {
  let handle: fileSystem.FileHandle
  try {
    handle = await files.open(path, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    return droppedDetail('unreadable')
  }
  try {
    const { size } = await handle.stat()
    if (size > MAX_JOURNAL_DETAIL_BYTES) {
      return droppedDetail('oversized')
    }
    return await handle.readFile('utf8')
  } catch {
    return droppedDetail('unreadable')
  } finally {
    await handle.close()
  }
}

function droppedDetail(reason: FieldDrop['reason']) {
  logDrop({ hop: 'journal', field: 'detail', reason })
  return undefined
}

/**
 * Runs a turn at most once for its exact command. The entry's digest is synced before any
 * provider effect; the turn's outcome line completes it, after the turn's detail record when it
 * has one. A partial entry requires reconciliation. A command that finds its entry gets the
 * recorded end without running again.
 */
export async function journalTurnEnd(
  path: string,
  command: Record<string, unknown>,
  execute: () => Promise<TurnEnd>,
  options: JournalOptions = {},
): Promise<TurnEnd> {
  return journalEntry(path, command, execute, options, () => recordedEnd(path, command, options))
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

  const runOutcome = async (): Promise<TurnEnd> => ({ outcome: await execute() })

  const recorded = async (): Promise<TurnEnd> => ({
    outcome: await recordedOutcome(path, command, files),
  })

  const end = await journalEntry(path, command, runOutcome, { signal, files }, recorded)
  return end.outcome
}

async function journalEntry(
  path: string,
  command: Record<string, unknown>,
  execute: () => Promise<TurnEnd>,
  options: JournalOptions,
  recorded: () => Promise<TurnEnd>,
): Promise<TurnEnd> {
  const files = options.files ?? fileSystem
  const digest = commandDigest(command)
  const file = await files.open(path, 'wx', 0o600).catch((error) => {
    if (error.code !== 'EEXIST') {
      throw error
    }
    return undefined
  })
  if (!file) {
    return recorded()
  }
  try {
    await file.writeFile(digest + '\n')
    await file.sync()
    await syncDirectory(files, dirname(path))
    const end = await execute()
    options.signal?.throwIfAborted()
    // The detail takes no signal, so a cancellation during it still completes the entry.
    const detail = journalDetail(end)
    if (detail) {
      await publishDetail(files, path, digest + '\n' + JSON.stringify(detail) + '\n')
    }
    await file.writeFile(end.outcome + '\n')
    await file.sync()
    return end
  } finally {
    await file.close()
  }
}

/**
 * Publishes a detail record under its final name only once its bytes are synced: a temporary
 * file, written and synced, then renamed, then the directory synced. Any failed step logs
 * `journal_detail_unavailable` and leaves the entry to recover its outcome alone.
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
