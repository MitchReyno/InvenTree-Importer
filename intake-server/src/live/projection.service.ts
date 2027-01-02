import type { Pool, PoolClient, QueryResultRow } from 'pg'
import type { Statements } from '#/db/statements.ts'
import { selectEventWindow } from '#/db/stream.repository.ts'
import { selectTargetOnContext } from '#/db/targets.repository.ts'
import { agentSettingsRevision } from '#/agents/settings.service.ts'
import { selectBatchHeads } from './projection.repository.ts'
import {
  LIVE_MAX_STREAMS,
  LIVE_REPLAY_WINDOW,
  LIVE_TOPICS,
  type LiveCursorDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import type { DevConfig } from '#/config.ts'
import { ProjectionAborted } from './projection-gate.service.ts'
import {
  NO_PROGRESS,
  STATUS_KIND,
  windowProgress,
  type WindowProgress,
} from './progress.service.ts'
import { windowTopics, type LiveTopic } from './topics.ts'

export interface LiveHead extends LiveCursorDto {
  batch_id: string
  reset: boolean
  /** What the window since the client's cursor changed; every topic for a reset. */
  topics: LiveTopic[]
  /** What that window can show at once, before the browser reads anything. */
  progress: WindowProgress
}

/** One pass's reading of a subscription's scope, from a single snapshot. */
export interface LiveProjection {
  heads: LiveHead[]
  truncated: boolean
  settingsRevision: string
}

/**
 * The window between the client's cursor and the head. It is a reset when the cursor is unknown
 * or ahead, the window is too long or not contiguous, or it holds a kind with no topics.
 */
async function projectWindow(
  db: Statements,
  { stream_id: streamId, batch_id: batchId, sequence: head }: LiveCursorDto & { batch_id: string },
  cursor: string | undefined,
): Promise<Pick<LiveHead, 'reset' | 'topics' | 'progress'>> {
  const everything = { reset: true, topics: [...LIVE_TOPICS], progress: NO_PROGRESS }
  if (cursor === undefined || BigInt(cursor) > BigInt(head)) {
    return everything
  }
  const distance = BigInt(head) - BigInt(cursor)
  if (distance === 0n) {
    return { reset: false, topics: [], progress: NO_PROGRESS }
  }
  if (distance > BigInt(LIVE_REPLAY_WINDOW)) {
    return everything
  }
  const replay = await selectEventWindow(
    db,
    streamId,
    cursor,
    head,
    LIVE_REPLAY_WINDOW,
    STATUS_KIND,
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
  if (!topics) {
    return everything
  }

  return { reset: false, topics, progress: await windowProgress(db, batchId, replay.rows) }
}

/** A projection in its own transaction on `pool`, with no deadline. */
export async function liveProjection(
  pool: Pool,
  config: DevConfig,
  cursors: readonly LiveCursorDto[],
) {
  return transaction(pool, (client) => projectHeads(client, config, cursors))
}

/**
 * Reads the subscription's heads and the agent settings revision in the caller's new transaction.
 * Only sequence hints, that revision and display-only status lines leave this boundary; journal
 * payloads never become a socket command. Once `signal` aborts no further query starts.
 */
export async function projectHeads(
  client: PoolClient,
  config: DevConfig,
  cursors: readonly LiveCursorDto[],
  signal: AbortSignal = new AbortController().signal,
): Promise<LiveProjection> {
  const query = async <R extends QueryResultRow>(text: string, values?: unknown[]) => {
    if (signal.aborted) {
      throw signal.reason instanceof ProjectionAborted
        ? signal.reason
        : new ProjectionAborted('closed')
    }
    return client.query<R>(text, values)
  }

  // Every statement of the pass goes through the guard, the repositories' included.
  const db: Statements = { query }

  await query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const authority = await selectTargetOnContext(db, config.targetId, config.targetContextId)
  if (authority.rowCount !== 1) {
    throw new Error('live_context_changed')
  }
  const rows = await selectBatchHeads(
    db,
    config.actorId,
    config.targetId,
    config.targetContextId,
    LIVE_MAX_STREAMS + 1,
  )
  const previous = new Map(cursors.map((cursor) => [cursor.stream_id, cursor.sequence]))
  const heads: LiveHead[] = []
  for (const row of rows.rows.slice(0, LIVE_MAX_STREAMS)) {
    const window = await projectWindow(db, row, previous.get(row.stream_id))
    heads.push({ ...row, ...window })
  }
  // Read in the heads' snapshot, so a pass never reports a save its heads predate.
  const settingsRevision = await agentSettingsRevision(db, config)
  return { heads, truncated: rows.rows.length > LIVE_MAX_STREAMS, settingsRevision }
}
