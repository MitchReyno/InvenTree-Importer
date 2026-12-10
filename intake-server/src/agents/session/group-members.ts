import type { PoolClient } from 'pg'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import type { SessionGroupLotDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { matchHolds } from '#/processing/match/held.ts'
import { fail } from '#/processing/model.ts'
import { processingAttemptLots, processingJobs } from '#/processing/schema.ts'

/** A lot of a lot group's session, as the inbox's `readsLot` and the group wake read it. */
export interface GroupMember {
  jobId: string
  lotId: string
  /** The lot job's state now. */
  state: SessionGroupLotDto['state']
  membership: SessionGroupLotDto['membership']
  /** Match holds the active lot, so the session reads none of its items until Match clears it. */
  held: boolean
  /** The lot's job still names this attempt as its current one. */
  current: boolean
}

/**
 * The lots each lot group's attempt serves, its anchor lot first and the rest in the order they
 * joined. Attempts that aren't lot groups have no entry.
 */
export async function groupMembers(client: PoolClient, attemptIds: readonly string[]) {
  const members = new Map<string, GroupMember[]>()
  if (attemptIds.length === 0) {
    return members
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
        current: sql<boolean>`(${processingJobs.currentAttemptId} IS NOT DISTINCT FROM ${processingAttemptLots.attemptId})`,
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
    const member: GroupMember = {
      jobId: row.jobId,
      lotId: row.lotId,
      state: row.state,
      membership: row.membership,
      held: row.held,
      current: row.current,
    }
    members.set(row.attemptId, [...(members.get(row.attemptId) ?? []), member])
  }
  return members
}
