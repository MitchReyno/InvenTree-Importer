// What explains a failed turn, kept beside its journal entry so a turn recovered from the journal
// keeps its cause. It is optional: the entry alone decides the outcome, and is complete before this
// record is written.
import { open } from 'node:fs/promises'
import { commandDigest, writeNewDurably, type TurnOutcome } from '#/agents/shared-vm/journal.ts'
import { log } from '#/events/log.ts'
import { sleep } from '#/time/clock.ts'
import { dropReporter, finalFrame, readFinalFrame, type TurnEnd } from './turn-end.ts'

/** The fields are short codes from fixed lists, so a larger record is not one this wrote. */
export const MAX_DETAIL_BYTES = 4096

/** How long a turn's report waits for its record, so stalled storage can't hold the report. */
export const DETAIL_WAIT_MS = 200

function detailPath(journalPath: string) {
  return journalPath + '.detail'
}

/**
 * Records what a failed turn's end carries beyond its outcome, if anything. Call it once the
 * outcome is journaled. It never throws: a record that can't be written costs only the detail.
 */
export async function recordDetail(
  journalPath: string,
  command: Record<string, unknown>,
  end: TurnEnd,
) {
  const frame = finalFrame(end)
  const explains = Object.keys(frame).length > 1
  if (!explains) {
    return
  }
  const text = commandDigest(command) + '\n' + JSON.stringify(frame) + '\n'
  const written = writeNewDurably(detailPath(journalPath), text).then(
    () => true,
    (error: unknown) => {
      log.warn({ event: 'journal_detail_unavailable', reason: 'write_failed', error })
      return true
    },
  )
  const settled = new AbortController()
  const waited = sleep(DETAIL_WAIT_MS, { signal: settled.signal }).then(
    () => false,
    () => false,
  )
  const finished = await Promise.race([written, waited])
  settled.abort()
  if (!finished) {
    log.warn({ event: 'journal_detail_unavailable', reason: 'write_slow' })
  }
}

/**
 * The end a journaled outcome stands for, with the detail recorded for exactly this command and
 * outcome. An entry without a usable record is its outcome alone.
 */
export async function withRecordedDetail(
  journalPath: string,
  command: Record<string, unknown>,
  outcome: TurnOutcome,
  provider: 'claude' | 'codex',
): Promise<TurnEnd> {
  if (outcome === 'done') {
    return { outcome }
  }
  let text: string | undefined
  try {
    text = await boundedText(detailPath(journalPath))
  } catch (error) {
    // Older guests write no record, and most failures have nothing to add.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn({ event: 'journal_detail_unavailable', reason: 'read_failed', error })
    }
    return { outcome }
  }
  const frame = text === undefined ? undefined : recordedFrame(text, commandDigest(command))
  const end = frame && readFinalFrame(frame, provider, dropReporter(), 'journal')
  if (end?.outcome !== outcome) {
    log.warn({ event: 'journal_detail_unavailable', reason: 'invalid' })
    return { outcome }
  }
  return end
}

/** The file's text, or undefined when it is larger than a record can be. */
async function boundedText(path: string) {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(MAX_DETAIL_BYTES + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    return bytesRead > MAX_DETAIL_BYTES ? undefined : buffer.toString('utf8', 0, bytesRead)
  } finally {
    await file.close()
  }
}

/** A record cut short by a crash has no final newline, or no longer parses. */
function recordedFrame(text: string, digest: string): Record<string, unknown> | undefined {
  const [recordedDigest, json, rest, ...more] = text.split('\n')
  if (recordedDigest !== digest || rest !== '' || more.length > 0) {
    return undefined
  }
  try {
    const frame: unknown = JSON.parse(json)
    return frame !== null && typeof frame === 'object' && !Array.isArray(frame)
      ? (frame as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
