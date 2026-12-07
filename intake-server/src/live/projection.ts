import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  LIVE_MAX_STREAMS,
  LIVE_REPLAY_WINDOW,
  LIVE_TOPICS,
  type LiveCursorDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import type { DevConfig } from '#/config.ts'
import { ProjectionAborted } from './projection-gate.ts'
import { windowTopics, type LiveTopic } from './topics.ts'

export interface LiveHead extends LiveCursorDto {
  batch_id: string
  reset: boolean
  /** What the window since the client's cursor changed; every topic for a reset. */
  topics: LiveTopic[]
}

type Query = <R extends QueryResultRow>(text: string, values?: unknown[]) => Promise<{ rows: R[] }>

/**
 * The window between the client's cursor and the head. It is a reset when the cursor is unknown
 * or ahead, the window is too long or not contiguous, or it holds a kind with no topics.
 */
async function projectWindow(
  query: Query,
  streamId: string,
  head: string,
  cursor: string | undefined,
): Promise<{ reset: boolean; topics: LiveTopic[] }> {
  const everything = { reset: true, topics: [...LIVE_TOPICS] }
  if (cursor === undefined || BigInt(cursor) > BigInt(head)) {
    return everything
  }
  const distance = BigInt(head) - BigInt(cursor)
  if (distance === 0n) {
    return { reset: false, topics: [] }
  }
  if (distance > BigInt(LIVE_REPLAY_WINDOW)) {
    return everything
  }
  const replay = await query<{ sequence: string; kind: string }>(
    `SELECT sequence,kind FROM public.ui_event
     WHERE stream_id=$1 AND sequence>$2 AND sequence<=$3
     ORDER BY sequence LIMIT $4`,
    [streamId, cursor, head, LIVE_REPLAY_WINDOW],
  )
  const contiguous =
    BigInt(replay.rows.length) === distance &&
    replay.rows.every(
      (event, index) => BigInt(event.sequence) === BigInt(cursor) + BigInt(index) + 1n,
    )
  if (!contiguous) {
    return everything
  }
  const topics = windowTopics(replay.rows.map((event) => event.kind))
  return topics ? { reset: false, topics } : everything
}

/** A projection in its own transaction on `pool`, with no deadline. */
export async function liveProjection(
  pool: Pool,
  config: DevConfig,
  batchId: string | null,
  cursors: readonly LiveCursorDto[],
) {
  return transaction(pool, (client) => projectHeads(client, config, batchId, cursors))
}

/**
 * Reads the subscription's heads in the caller's new transaction. Only sequence hints leave this
 * boundary; journal payloads never become a socket command. Once `signal` aborts no further query
 * starts.
 */
export async function projectHeads(
  client: PoolClient,
  config: DevConfig,
  batchId: string | null,
  cursors: readonly LiveCursorDto[],
  signal: AbortSignal = new AbortController().signal,
) {
  const query = async <R extends QueryResultRow>(text: string, values?: unknown[]) => {
    if (signal.aborted) {
      throw signal.reason instanceof ProjectionAborted
        ? signal.reason
        : new ProjectionAborted('closed')
    }
    return client.query<R>(text, values)
  }

  await query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const authority = await query(
    'SELECT id FROM public.target WHERE id=$1 AND current_context_id=$2',
    [config.targetId, config.targetContextId],
  )
  if (authority.rowCount !== 1) {
    throw new Error('live_context_changed')
  }
  const rows = await query<{ batch_id: string; stream_id: string; sequence: string }>(
    `SELECT b.id AS batch_id,b.stream_id,s.head AS sequence
     FROM public.capture_batch b JOIN public.ui_stream s ON s.id=b.stream_id
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
     ORDER BY (b.id=$4::uuid) DESC NULLS LAST,b.updated_at DESC,b.id DESC LIMIT $5`,
    [config.actorId, config.targetId, config.targetContextId, batchId, LIVE_MAX_STREAMS + 1],
  )
  if (batchId && !rows.rows.some((row) => row.batch_id === batchId)) {
    throw new Error('live_batch_unavailable')
  }
  const previous = new Map(cursors.map((cursor) => [cursor.stream_id, cursor.sequence]))
  const heads: LiveHead[] = []
  for (const row of rows.rows.slice(0, LIVE_MAX_STREAMS)) {
    const window = await projectWindow(
      query,
      row.stream_id,
      row.sequence,
      previous.get(row.stream_id),
    )
    heads.push({ ...row, ...window })
  }
  return { heads, truncated: rows.rows.length > LIVE_MAX_STREAMS }
}
