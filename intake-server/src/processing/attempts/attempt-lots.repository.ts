import type { MatchBindingDto, SessionStateDto } from '@invimport/contracts'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { matchHolds } from '#/processing/match/held.repository.ts'
import type { MembershipEnd } from '#/processing/model.ts'
import { processingAttemptLots, processingAttempts, processingJobs } from '#/processing/schema.ts'

export function selectMemberOpenQuestion(client: PoolClient, attemptId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_question q
     JOIN public.processing_attempt_lot m ON m.attempt_id=q.attempt_id AND m.job_id=q.job_id
     WHERE q.attempt_id=$1 AND m.state='active' AND q.state='open' LIMIT 1`,
    [attemptId],
  )
}

export function selectAnyCurrentMember(client: PoolClient, attemptId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=m.attempt_id
     WHERE m.attempt_id=$1 AND m.state='active' LIMIT 1`,
    [attemptId],
  )
}

export function lockMemberJobs(client: PoolClient, attemptId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_job WHERE id IN (
       SELECT job_id FROM public.processing_attempt_lot WHERE attempt_id=$1)
     ORDER BY id FOR UPDATE`,
    [attemptId],
  )
}

export function selectGroupedCurrentMember(client: PoolClient, attemptId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
         JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id
         JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=m.attempt_id
         WHERE m.attempt_id=$1 AND m.state='active' LIMIT 1`,
    [attemptId],
  )
}

export function selectActiveMemberInputs(client: PoolClient | Pool, attemptId: string) {
  return client.query<{
    job_id: string
    lot_id: string
    input_id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT m.job_id, j.subject_id AS lot_id, m.input_id, i.manifest_bytes, i.manifest_digest
     FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id
     JOIN public.processing_input i ON i.id=m.input_id
     WHERE m.attempt_id=$1 AND m.state='active'
     ORDER BY m.joined_at, m.job_id`,
    [attemptId],
  )
}

export function selectCurrentMember(client: PoolClient, attemptId: string, jobId: string | null) {
  return client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=m.attempt_id
     WHERE m.attempt_id=$1 AND m.state='active' AND ($2::uuid IS NULL OR m.job_id=$2)
     LIMIT 1`,
    [attemptId, jobId],
  )
}

export function selectMemberJobs(client: PoolClient, attemptId: string) {
  return client.query<{ id: string; subject_id: string | null }>(
    `SELECT j.id, j.subject_id FROM public.processing_attempt_lot m
       JOIN public.processing_job j ON j.id=m.job_id
      WHERE m.attempt_id=$1`,
    [attemptId],
  )
}

function jobMemberships(client: PoolClient, where: SQL | undefined) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        grouped: sql<boolean>`EXISTS (SELECT 1 FROM public.processing_lot_group g
                                       WHERE g.attempt_id = ${processingAttempts.id})`,
        membership: processingAttemptLots.state,
        held: sql<boolean>`${matchHolds(queryDatabase(client))}`,
        subjectId: processingJobs.subjectId,
        attemptState: processingAttempts.state,
        sessionState: sql<SessionStateDto | null>`(SELECT s.session_state FROM public.agent_session s
                                                    WHERE s.attempt_id = ${processingAttempts.id})`,
        jobId: processingJobs.id,
      })
      .from(processingJobs)
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingJobs.currentAttemptId))
      .leftJoin(
        processingAttemptLots,
        and(
          eq(processingAttemptLots.attemptId, processingJobs.currentAttemptId),
          eq(processingAttemptLots.jobId, processingJobs.id),
        ),
      )
      .where(where),
  )
}

export function selectJobMembership(client: PoolClient, attemptId: string, id: string) {
  return jobMemberships(
    client,
    and(eq(processingJobs.id, id), eq(processingJobs.currentAttemptId, attemptId)),
  )
}

/** Each job's membership in its current attempt. */
export function selectCurrentMemberships(client: PoolClient, jobIds: readonly string[]) {
  return jobMemberships(client, inArray(processingJobs.id, [...jobIds]))
}

export function countActivePeers(client: PoolClient, attemptId: string, jobId: string) {
  return client.query<{ peers: number }>(
    `SELECT count(*)::int AS peers FROM public.processing_attempt_lot
     WHERE attempt_id=$1 AND job_id<>$2 AND state='active'`,
    [attemptId, jobId],
  )
}

export function updateMembershipEnded(
  client: PoolClient,
  groupAttemptId: string,
  jobId: string,
  why: MembershipEnd,
) {
  return client.query<{ lot_id: string }>(
    `UPDATE public.processing_attempt_lot m SET state=$3, ended_at=now()
     FROM public.processing_job j
     WHERE m.attempt_id=$1 AND m.job_id=$2 AND m.state='active' AND j.id=m.job_id
     RETURNING j.subject_id AS lot_id`,
    [groupAttemptId, jobId, why],
  )
}

/** The lot's membership before this attempt's, if its group failed: once done too, with `finished`. */
export function selectPreviousGroupFailed(
  client: PoolClient,
  jobId: string,
  attemptId: string,
  finished: boolean,
) {
  return client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
     WHERE m.job_id=$1 AND m.attempt_id<>$2
       AND (m.state='failed' OR ($3 AND m.state='finished' AND EXISTS (
         SELECT 1 FROM public.processing_attempt a WHERE a.id=m.attempt_id AND a.state='failed')))
       AND m.joined_at = (SELECT max(x.joined_at) FROM public.processing_attempt_lot x
                          WHERE x.job_id=$1 AND x.attempt_id<>$2)
       AND NOT EXISTS (SELECT 1 FROM public.processing_lot_restart r
                       WHERE r.job_id=$1 AND r.restarted_at > m.ended_at)`,
    [jobId, attemptId, finished],
  )
}

export function selectMemberSealedBinding(client: PoolClient, attemptId: string, jobId: string) {
  return client.query<{ binding: MatchBindingDto | null }>(
    `SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb #> '{match,binding}' AS binding
     FROM public.processing_attempt_lot m JOIN public.processing_input i ON i.id=m.input_id
     WHERE m.attempt_id=$1 AND m.job_id=$2`,
    [attemptId, jobId],
  )
}

export function selectEarlierSessionCounts(client: PoolClient, map: string[], map2: string[]) {
  return client.query<{ job_id: string; earlier: string }>(
    `SELECT m.job_id, count(*)::text AS earlier
       FROM public.processing_attempt_lot m
       JOIN public.agent_session s ON s.attempt_id = m.attempt_id
       JOIN unnest($1::uuid[], $2::uuid[]) AS job(id, current_attempt_id) ON job.id = m.job_id
      WHERE s.session_state IS NOT NULL
        AND m.attempt_id <> job.current_attempt_id
      GROUP BY m.job_id`,
    [map, map2],
  )
}

export function insertAttemptLot(
  client: PoolClient,
  attemptId: `${string}-${string}-${string}-${string}-${string}`,
  memberJobId: string,
  inputIds: string,
) {
  return client.query(
    `INSERT INTO public.processing_attempt_lot(attempt_id,job_id,input_id) VALUES($1,$2,$3)`,
    [attemptId, memberJobId, inputIds],
  )
}

export function selectEndedGroupMember(client: PoolClient, attemptId: string, jobId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
     JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id
     WHERE m.attempt_id=$1 AND m.job_id=$2 AND m.state<>'active'`,
    [attemptId, jobId],
  )
}

export function updateMembershipsReleased(client: PoolClient, whole: string[], state: 'released') {
  return client.query(
    `UPDATE public.processing_attempt_lot SET state=$2, ended_at=now()
       WHERE attempt_id = ANY($1::uuid[]) AND state='active'`,
    [whole, state],
  )
}

/** Which session reads each lot job's inbox now, or the queue entry it waits in for one. */
export function selectLotReaders(client: PoolClient, jobIds: readonly string[]) {
  return client.query<{ job_id: string; reader: string | null; waiting: string | null }>(
    `SELECT j.id AS job_id,
            CASE WHEN j.state='unclaimed' THEN j.queue_generation::text END AS waiting,
            (SELECT a.id FROM public.processing_attempt a
               JOIN public.agent_session s ON s.attempt_id=a.id
              WHERE a.id=j.current_attempt_id
                AND a.state NOT IN ('superseded','cancelled','failed')
                -- Sessions only Start fresh goes on from.
                AND s.session_state NOT IN ('cancelled','failed','resume_unavailable','waiting_for_login')
                AND (NOT EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=a.id)
                  OR EXISTS (SELECT 1 FROM public.processing_attempt_lot m
                              WHERE m.attempt_id=a.id AND m.job_id=j.id AND m.state='active'))) AS reader
       FROM public.processing_job j WHERE j.id=ANY($1::uuid[])`,
    [[...jobIds]],
  )
}
