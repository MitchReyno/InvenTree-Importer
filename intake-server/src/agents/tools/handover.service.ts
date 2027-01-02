import type { PoolClient } from 'pg'
import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { lotReaders } from '#/processing/reads.service.ts'
import {
  insertHandovers,
  selectNamedItems,
  updateHandoverAttempt,
  updateHandoverGeneration,
  type NamedItemRow,
} from './handover.repository.ts'

/** Where moved messages go: the attempt Start fresh made, or the queue entry it left the lot. */
type Replacement = { attemptId: string } | { queueGeneration: string }

/**
 * Moves the messages sent to the session Start fresh replaces, and not yet given to it, to the
 * replacement. The caller holds the batch's exclusive lock, which every delivery shares, so each
 * message is either given to the old session or moved, never both.
 */
export async function handOverChat(
  client: PoolClient,
  jobId: string,
  fromAttemptId: string,
  replacement: Replacement,
) {
  const made = 'attemptId' in replacement
  await insertHandovers(
    client,
    jobId,
    fromAttemptId,
    made ? replacement.attemptId : null,
    made ? null : replacement.queueGeneration,
  )
}

/** Whether no session has taken the lot's queue entry, so messages may still wait for it. */
export async function waitingToRestart(client: PoolClient, jobId: string) {
  const { rows } = await lotReaders(client, [jobId])
  return rows[0]?.waiting != null
}

/**
 * The lot's entry is replaced by the next before any session took it, by Start fresh again or by an
 * edit while it waits: the messages waiting for its session follow it.
 */
export async function followRestart(client: PoolClient, jobId: string, queueGeneration: string) {
  await updateHandoverGeneration(client, jobId, queueGeneration)
}

/** The claim that takes a restarted lot's queue entry makes the replacement its messages wait for. */
export async function claimHandedChat(
  client: PoolClient,
  attemptId: string,
  entries: readonly { jobId: string; generation: string }[],
) {
  for (const entry of entries) {
    await updateHandoverAttempt(client, entry.jobId, entry.generation, attemptId)
  }
}

/** The session reading a lot's inbox now, or the queue generation the lot waits in for one. */
interface LotReader {
  reader: string | null
  waiting: string | null
}

/** What a history shows of a message that names its session. */
export type NamedDelivery = Pick<
  Extract<SessionHistoryEntryDto, { read: boolean }>,
  'read' | 'delivered' | 'undelivered' | 'moved_from' | 'moved_to'
>

/**
 * How a message that names its session stands, as `viewer`'s history shows it, or as the lot's
 * whole history does with none. Read means acknowledged by the session it belongs to: a later
 * session's cursor also passes messages that session was never given.
 */
export function namedDelivery(
  item: Pick<NamedItemRow, 'expected_attempt_id' | 'acked_by' | 'given' | 'moves'>,
  lot: LotReader | undefined,
  viewer: string | null,
): NamedDelivery {
  let holder = item.expected_attempt_id
  let from: string | null = null
  // Ends: each move is to an attempt made after the one it leaves.
  while (holder !== viewer) {
    const next = item.moves.find((move) => move.from === holder)?.to
    if (!next) {
      break
    }
    from = holder
    holder = next
  }
  const movedFrom = from === null ? {} : { moved_from: from }

  const move = item.moves.find((candidate) => candidate.from === holder)
  if (move) {
    // An entry that ended without a session leaves its messages with no one to read them.
    const waiting = move.to === null && lot?.waiting === move.generation
    return move.to !== null || waiting
      ? { read: false, ...movedFrom, moved_to: move.to }
      : { read: false, ...movedFrom, undelivered: 'not_delivered' }
  }
  if (item.acked_by === holder) {
    return { read: true, ...movedFrom }
  }
  if (lot?.reader === holder) {
    return { read: false, ...(item.given ? { delivered: true as const } : {}), ...movedFrom }
  }
  return {
    read: false,
    ...movedFrom,
    undelivered: item.given ? 'unconfirmed' : 'not_delivered',
  }
}

/** Each named message's delivery by item ID; items that name no session have no entry. */
export async function namedDeliveries(
  client: PoolClient,
  itemIds: readonly string[],
  viewer: string | null,
) {
  if (!itemIds.length) {
    return new Map<string, NamedDelivery>()
  }
  const { rows } = await selectNamedItems(client, itemIds)
  const readers = await lotReaders(client, [...new Set(rows.map((row) => row.lineage_id))])
  const lots = new Map(readers.rows.map(({ job_id, ...lot }) => [job_id, lot] as const))
  return new Map(
    rows.map((row) => [row.id, namedDelivery(row, lots.get(row.lineage_id), viewer)] as const),
  )
}
