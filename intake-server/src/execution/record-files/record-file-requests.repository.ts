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

/** Asks the run's open request to stop; the runner ends it. */
export function stopOpenRequest(client: PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set({ stopRequested: true })
      .where(
        and(
          eq(recordFileRequests.runId, runId),
          ne(recordFileRequests.state, 'ended'),
          eq(recordFileRequests.stopRequested, false),
        ),
      ),
  )
}

/** Takes up a queued request as of the round's latest dispatch. */
export function claimRequest(client: PoolClient, id: string, dispatchSequence: bigint) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set({ state: 'sending', dispatchSequence })
      .where(and(eq(recordFileRequests.id, id), eq(recordFileRequests.state, 'queued'))),
  )
}

/** Puts back a request that gave way, so it is taken up again. */
export function requeueRequest(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set({ state: 'queued' })
      .where(and(eq(recordFileRequests.id, id), eq(recordFileRequests.state, 'sending'))),
  )
}

export function endRequest(client: PoolClient, id: string, endCode: RecordFileEnd) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(recordFileRequests)
      .set({ state: 'ended', endCode, endedAt: sql`now()` })
      .where(and(eq(recordFileRequests.id, id), ne(recordFileRequests.state, 'ended'))),
  )
}
