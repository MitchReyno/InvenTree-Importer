import type { PoolClient } from 'pg'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingAttempts, processingQuestions } from './schema.ts'
import {
  endGroupMembership,
  LIVE_ATTEMPT_STATES,
  lotGroupOf,
  type MembershipEnd,
} from './lot-groups.ts'

/** The per-lot sessions a stable identity starts, in parallel. Inventory waits for both. */
export const SUCCESSOR_STAGES = ['research', 'images'] as const

/**
 * Caller holds the actor lane and selected job lock before invalidating attempts/questions.
 *
 * A lot a group's attempt holds beside other active lots leaves only its membership (`why`, a
 * release unless the caller says otherwise) and the group goes on; any other live attempt holding
 * the job, a one-lot group's included, is superseded as before.
 */
export async function supersedeJobAttempts(
  client: PoolClient,
  jobId: string,
  why: MembershipEnd = 'released',
) {
  // Live attempts holding the job, and any lot group still naming it as an active member, even
  // one whose session finished: a finished group resumes for its other lots' input.
  const held = await client.query<{ attempt_id: string; live: boolean }>(
    `SELECT DISTINCT a.id AS attempt_id, a.state = ANY($2::text[]) AS live
     FROM public.processing_attempt a
     LEFT JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=$1
     WHERE (a.job_id=$1 AND a.state = ANY($2::text[]))
        OR (m.state='active' AND (a.state = ANY($2::text[])
          OR EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=a.id)))
     ORDER BY 1`,
    [jobId, [...LIVE_ATTEMPT_STATES]],
  )
  const whole: string[] = []
  for (const { attempt_id: attemptId, live } of held.rows) {
    const group = await lotGroupOf(client, attemptId)
    const peers = group ? (await endGroupMembership(client, group, jobId, why)).peers : false
    if (peers || !live) {
      continue
    }
    whole.push(attemptId)
  }
  if (whole.length) {
    await executeDatabaseQuery(
      queryDatabase(client)
        .update(processingAttempts)
        .set({ state: 'superseded' })
        .where(
          and(
            inArray(processingAttempts.id, whole),
            inArray(processingAttempts.state, [...LIVE_ATTEMPT_STATES]),
          ),
        ),
    )
    // Its lots' parts in it end with it; a one-lot group's lot was told nothing it didn't make.
    await client.query(
      `UPDATE public.processing_attempt_lot SET state='released', ended_at=now()
       WHERE attempt_id = ANY($1::uuid[]) AND state='active'`,
      [whole],
    )
  }
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(processingQuestions)
      .set({ state: 'superseded', revision: sql`${processingQuestions.revision}+1` })
      .where(and(eq(processingQuestions.jobId, jobId), eq(processingQuestions.state, 'open'))),
  )
  // Logical supersession does not prove that a held worker command ended.
}
