import type { Pool, PoolClient } from 'pg'
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { recordFileRequests, type RecordFileEnd } from '#/execution/schema.ts'

/** Each run's newest request; it is the open one when any is. */
export function selectLatestRequests(client: Pool | PoolClient, runIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([recordFileRequests.runId], {
        id: recordFileRequests.id,
        runId: recordFileRequests.runId,
        dispatchSequence: recordFileRequests.dispatchSequence,
        state: recordFileRequests.state,
        endCode: recordFileRequests.endCode,
        stopRequested: recordFileRequests.stopRequested,
        waitCode: recordFileRequests.waitCode,
      })
      .from(recordFileRequests)
      .where(inArray(recordFileRequests.runId, runIds))
      .orderBy(recordFileRequests.runId, desc(recordFileRequests.sequence)),
  )
}

/** Without an actor it is the runner's own. */
export function insertRequest(
  client: PoolClient,
  request: { id: string; runId: string; actorId: string | null; dispatchSequence: bigint },
) {
  return executeDatabaseQuery(queryDatabase(client).insert(recordFileRequests).values(request))
}

/** Stops the run's open request as of a dispatch, or takes the stop back as an operator's. */
export function setOpenRequestStop(
  client: PoolClient,
  runId: string,
  change:
    { stopRequested: true; dispatchSequence: bigint } | { stopRequested: false; actorId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set(change)
      .where(and(eq(recordFileRequests.runId, runId), ne(recordFileRequests.state, 'ended'))),
  )
}

/** Says why the runner can't send a queued request for now; it is forgotten once that changes. */
export function setQueuedWait(client: PoolClient, id: string, waitCode: string | null) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set({ waitCode })
      .where(and(eq(recordFileRequests.id, id), eq(recordFileRequests.state, 'queued'))),
  )
}

/** Moves an open request from one state to the other, as of one of the round's dispatches. */
export function moveRequest(
  client: PoolClient,
  id: string,
  from: 'queued' | 'sending',
  to: { state: 'queued' | 'sending'; dispatchSequence: bigint },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set({ ...to, waitCode: null })
      .where(and(eq(recordFileRequests.id, id), eq(recordFileRequests.state, from))),
  )
}

export function endOpenRequest(
  client: PoolClient,
  id: string,
  ended: { state: 'ended'; endCode: RecordFileEnd; dispatchSequence?: bigint },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set({ ...ended, waitCode: null, endedAt: sql`now()` })
      .where(and(eq(recordFileRequests.id, id), ne(recordFileRequests.state, 'ended'))),
  )
}
