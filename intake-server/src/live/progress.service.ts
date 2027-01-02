import {
  LIVE_MAX_PROGRESS_FRAMES,
  LIVE_PROGRESS_ENTRIES,
  type LiveFrameDto,
} from '@invimport/contracts'
import { OUTBOX_STREAM } from '#/agents/model.ts'
import { encodeHistoryCursor } from '#/agents/tools/history.service.ts'
import { statusLines, type StatusRef } from '#/agents/tools/outbox.service.ts'
import type { Statements } from '#/db/statements.ts'
import { keyedFailureRun } from '#/events/failure-run.ts'
import { attemptsOfBatch } from '#/processing/reads.service.ts'
import type { EventKind } from './topics.ts'

type ProgressFrame = Extract<LiveFrameDto, { type: 'progress' }>
type StatusLine = Awaited<ReturnType<typeof statusLines>>[number]

/** What one session did in a window, as its `progress` frame says it. */
export type SessionProgress = Pick<ProgressFrame, 'session_id' | 'status' | 'min_sort' | 'entries'>

export interface WindowProgress {
  sessions: SessionProgress[]
  /** Every status line the window announced was found, and its session is in `sessions`. */
  statusCovered: boolean
}

/** The event that announces a status line, and so names its outbox row. */
export const STATUS_KIND = 'session_status' satisfies EventKind

export const NO_PROGRESS: WindowProgress = { sessions: [], statusCovered: false }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SEQUENCE = /^[1-9][0-9]{0,18}$/

/** PostgreSQL's largest `bigint`, which a query refuses to go past. */
const MAX_SEQUENCE = 2n ** 63n - 1n

/** Shared by every socket's passes, since each meets the same events. */
// TODO(#1958): a replay of an earlier window logs its missing line again.
const leftOut = keyedFailureRun({
  failed: 'live_status_left_out',
  recovered: 'live_status_complete_again',
})

/** What an event's bytes say, or null for bytes that say nothing readable. */
function namedBy(payload: Buffer | null) {
  try {
    return payload && (JSON.parse(payload.toString('utf8')) as Record<string, unknown> | null)
  } catch {
    return null
  }
}

/** The row a status event names, or null when it names none this batch could have written. */
function statusRef(payload: Buffer | null, batchId: string): StatusRef | null {
  const named = namedBy(payload)
  const sessionId = named?.session_id
  const seq = named?.seq
  const readable =
    named?.batch_id === batchId &&
    typeof sessionId === 'string' &&
    UUID.test(sessionId) &&
    typeof seq === 'string' &&
    SEQUENCE.test(seq) &&
    BigInt(seq) <= MAX_SEQUENCE

  return readable ? { sessionId, seq } : null
}

/** Oldest first, as history orders one session's rows. */
const inOrder = (a: StatusLine, b: StatusLine) =>
  a.at.localeCompare(b.at) || (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1)

/**
 * The status lines a window's events announce, by session, for its `progress` frames. A session's
 * newest line goes out whole, and the position of its lowest says how far down its history the
 * window reached, so lines left out between them still count as covered. Anything the window
 * announced that can't be sent makes it uncovered, and the browser reads it instead.
 */
export async function windowProgress(
  db: Statements,
  batchId: string,
  events: readonly { kind: string; payload: Buffer | null }[],
): Promise<WindowProgress> {
  const announced = events.filter(({ kind }) => kind === STATUS_KIND)
  const refs = announced.flatMap(({ payload }) => statusRef(payload, batchId) ?? [])
  if (announced.length === 0) {
    return NO_PROGRESS
  }
  const own = await attemptsOfBatch(db, batchId, [...new Set(refs.map((ref) => ref.sessionId))])
  const lines = (await statusLines(db, refs)).filter(({ sessionId }) => own.has(sessionId))
  lines.sort(inOrder)
  const bySession = new Map<string, StatusLine[]>()
  for (const line of lines) {
    bySession.set(line.sessionId, [...(bySession.get(line.sessionId) ?? []), line])
  }
  const summarised = new Set(lines.slice(-LIVE_PROGRESS_ENTRIES))
  const sessions = [...bySession].map(([sessionId, all]): SessionProgress => {
    const lowest = all[0]!
    const newest = all.reduce((left, right) =>
      BigInt(right.seq) > BigInt(left.seq) ? right : left,
    )

    return {
      session_id: sessionId,
      status: { seq: newest.seq, text: newest.text, at: newest.at },
      min_sort: encodeHistoryCursor({
        at: lowest.at,
        stream: OUTBOX_STREAM,
        attemptId: sessionId,
        seq: lowest.seq,
      }),
      entries: all
        .filter((line) => summarised.has(line))
        .map((line) => ({
          id: `outbox:${sessionId}:${line.seq}`,
          at: line.at,
          summary: line.text,
        })),
    }
  })
  const everyLine = lines.length === announced.length
  if (everyLine) {
    leftOut.succeeded(batchId, { batch_id: batchId })
  } else {
    leftOut.failed(batchId, {
      batch_id: batchId,
      announced: announced.length,
      found: lines.length,
    })
  }

  return {
    sessions: sessions.slice(0, LIVE_MAX_PROGRESS_FRAMES),
    statusCovered: everyLine && sessions.length <= LIVE_MAX_PROGRESS_FRAMES,
  }
}
