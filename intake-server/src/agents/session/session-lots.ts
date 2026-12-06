import type { PoolClient } from 'pg'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import type { SessionGroupLotDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { matchHolds } from '#/processing/match/held.ts'
import { fail } from '#/processing/model.ts'
import { processingAttemptLots, processingJobs } from '#/processing/schema.ts'

/**
 * The lots each lot group's attempt serves, its anchor lot first and the rest in the order they
 * joined, each with its own job's state and whether Match holds it. Attempts that aren't lot groups
 * have no entry.
 */
export async function readSessionLots(client: PoolClient, attemptIds: readonly string[]) {
  const lots = new Map<string, SessionGroupLotDto[]>()
  if (attemptIds.length === 0) {
    return lots
  }

  const db = queryDatabase(client)
  const rows = await executeDatabaseQuery(
    db
      .select({
        attemptId: processingAttemptLots.attemptId,
        jobId: processingAttemptLots.jobId,
        lotId: processingJobs.subjectId,
        state: processingJobs.state,
        membership: processingAttemptLots.state,
        // A lot that has left the group is no longer this session's to wait on.
        held: sql<boolean>`(${processingAttemptLots.state} = 'active' AND ${matchHolds(db)})`,
      })
      .from(processingAttemptLots)
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttemptLots.jobId))
      .where(
        and(
          inArray(processingAttemptLots.attemptId, [...attemptIds]),
          sql`EXISTS (SELECT 1 FROM public.processing_lot_group g
                       WHERE g.attempt_id = ${processingAttemptLots.attemptId})`,
        ),
      )
      .orderBy(
        desc(sql`${processingAttemptLots.jobId} = (SELECT a.job_id FROM public.processing_attempt a
                                                    WHERE a.id = ${processingAttemptLots.attemptId})`),
        asc(processingAttemptLots.joinedAt),
        asc(processingAttemptLots.jobId),
      ),
  )

  for (const row of rows) {
    // A group serves lot jobs only; a membership without a lot breaks the group's binding.
    if (row.lotId === null) {
      fail('agent_session_binding_invalid', 503)
    }
    const lot: SessionGroupLotDto = {
      job_id: row.jobId,
      lot_id: row.lotId,
      state: row.state,
      membership: row.membership,
      held: row.held,
    }
    lots.set(row.attemptId, [...(lots.get(row.attemptId) ?? []), lot])
  }
  return lots
}
