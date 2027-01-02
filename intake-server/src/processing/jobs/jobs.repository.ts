import { and, eq, inArray, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import type { HistoryJob } from '#/agents/model.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingJobs } from '#/processing/schema.ts'
import { HAS_SESSION_HISTORY } from '#/processing/sessions/session-attempts.repository.ts'
import { CLASSIFIED_SESSIONS } from '#/agents/session/session-list.repository.ts'

export const processingJobColumns = {
  id: processingJobs.id,
  batch_id: processingJobs.batchId,
  subject_id: processingJobs.subjectId,
  stage: processingJobs.stage,
  revision: sql<string>`${processingJobs.revision}::text`,
  current_attempt_id: processingJobs.currentAttemptId,
  state: processingJobs.state,
}

export function shareJobsNoWait(client: PoolClient, map: string[]) {
  return client.query(
    'SELECT 1 FROM public.processing_job WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE NOWAIT',
    [map],
  )
}

export function selectBatchSessionSummaries(
  client: PoolClient,
  scopeParameters: (string | readonly string[] | Date | null)[],
  batchSummaryLimit: number,
) {
  return client.query<{
    batch_id: string
    archived: boolean
    sessions: string
    matching: string
    first_started_at: Date | null
  }>(
    `${CLASSIFIED_SESSIONS}
     SELECT g.batch_id, g.archived, g.sessions::text, g.matching::text,
            (SELECT min(t.created_at) FROM public.processing_transition t
               JOIN accounted started ON started.attempt_id=t.attempt_id
              WHERE started.batch_id=g.batch_id AND t.state='running') AS first_started_at
       FROM (
         SELECT batch_id, archived, count(*) AS sessions,
                count(*) FILTER (WHERE matches) AS matching, max(queued_at) AS newest
           FROM matched
          WHERE $7::text='all' OR NOT archived
          GROUP BY batch_id, archived
       ) g
      ORDER BY g.newest DESC, g.batch_id DESC
      LIMIT $10`,
    [...scopeParameters, batchSummaryLimit],
  )
}

export function shareJobCurrentAttempt(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ currentAttemptId: processingJobs.currentAttemptId })
      .from(processingJobs)
      .where(eq(processingJobs.id, id))
      .for('share'),
  )
}

export function selectBatchJobAttempts(client: PoolClient, batchId: string) {
  return client.query<{
    id: string
    stage: HistoryJob['stage']
    subject_id: string | null
    current_attempt_id: string
    /** The attempt is neither replaced nor cancelled. */
    attempt_stands: boolean
  }>(
    `SELECT j.id, j.stage, j.subject_id, j.current_attempt_id,
            COALESCE(a.state NOT IN ('cancelled','superseded'), false) AS attempt_stands
       FROM public.processing_job j
       LEFT JOIN public.processing_attempt a ON a.id=j.current_attempt_id
      WHERE j.batch_id=$1`,
    [batchId],
  )
}

export function lockJob(client: PoolClient, submissionLineageId: string) {
  return client.query(`SELECT 1 FROM public.processing_job WHERE id=$1 FOR UPDATE`, [
    submissionLineageId,
  ])
}

export function selectJobStages(client: PoolClient, ids: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingJobs.id, stage: processingJobs.stage })
      .from(processingJobs)
      .where(inArray(processingJobs.id, ids)),
  )
}

export function updateJobContinuationAttempt(
  client: PoolClient,
  currentAttemptId: `${string}-${string}-${string}-${string}-${string}`,
  state: (typeof processingJobs.$inferInsert)['state'],
  id: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingJobs)
      .set({
        currentAttemptId: currentAttemptId,
        state: state,
        revision: sql`${processingJobs.revision}+1`,
      })
      .where(eq(processingJobs.id, id)),
  )
}

export function lockBatchJob(client: PoolClient, batchId: string, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(processingJobColumns)
      .from(processingJobs)
      .where(and(eq(processingJobs.batchId, batchId), eq(processingJobs.id, id)))
      .for('update'),
  )
}

export function updateCancelledJob(
  client: PoolClient,
  state: (typeof processingJobs.$inferInsert)['state'],
  id: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingJobs)
      .set({ state: state, revision: sql`${processingJobs.revision}+1` })
      .where(eq(processingJobs.id, id)),
  )
}

export function selectLotSessionJobs(client: PoolClient, lotId: string) {
  return client.query<{ id: string }>(
    `SELECT j.id FROM public.processing_job j
     JOIN public.processing_lot_work w ON w.job_id=j.id
     JOIN public.agent_session s ON s.attempt_id=w.attempt_id
     WHERE j.subject_id=$1 AND j.stage IN ('research','images')
       AND w.attempt_state NOT IN ('cancelled','superseded')
       AND (w.group_lineage_id IS NULL OR w.membership_state='active') AND s.session_state IS NOT NULL
     ORDER BY j.id`,
    [lotId],
  )
}

/** Whether a session works on the job now or will: it waits unclaimed, or its attempt still stands. */
export function selectJobStanding(client: PoolClient, jobId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_job j
     LEFT JOIN public.processing_attempt a ON a.id=j.current_attempt_id
     WHERE j.id=$1 AND (j.state='unclaimed' OR a.state NOT IN ('cancelled','superseded'))`,
    [jobId],
  )
}

export function lockLeadJob(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingJobs.id })
      .from(processingJobs)
      .where(and(eq(processingJobs.batchId, batchId), sql`${processingJobs.stage}='examine'`))
      .for('update'),
  )
}

export function insertLeadJob(client: PoolClient, row: typeof processingJobs.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingJobs).values(row))
}

export function selectUnclaimedJobs(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: processingJobs.id,
        subjectId: processingJobs.subjectId,
        stage: processingJobs.stage,
        revision: processingJobs.revision,
      })
      .from(processingJobs)
      .where(and(eq(processingJobs.batchId, batchId), eq(processingJobs.state, 'unclaimed')))
      .orderBy(processingJobs.subjectId, processingJobs.stage),
  )
}

/**
 * Lot jobs with no attempt whose wait has ended: those a session has held and, if `failed` is
 * asked for, those that failed before one did.
 */
export function selectEndedJobs(
  client: PoolClient,
  batchId: string,
  { failed }: { failed: boolean },
) {
  return client.query<{
    id: string
    subject_id: string
    stage: 'research' | 'images'
    revision: string
    state: 'superseded' | 'cancelled' | 'failed'
  }>(
    `SELECT j.id, j.subject_id, j.stage, j.revision::text AS revision, j.state
       FROM public.processing_job j
      WHERE j.batch_id=$1 AND j.current_attempt_id IS NULL AND j.state<>'unclaimed'
        AND (($2 AND j.state='failed')
          OR EXISTS (SELECT 1 FROM public.processing_attempt_lot m WHERE m.job_id=j.id))
      ORDER BY j.subject_id, j.stage`,
    [batchId, failed],
  )
}

export function lockLotStageJob(
  client: PoolClient,
  batchId: string,
  subjectId: string,
  stage: 'research' | 'images',
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(processingJobColumns)
      .from(processingJobs)
      .where(
        and(
          eq(processingJobs.batchId, batchId),
          eq(processingJobs.subjectId, subjectId),
          eq(processingJobs.stage, stage),
        ),
      )
      .for('update'),
  )
}

export function selectBatchJobPairs(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ subjectId: processingJobs.subjectId, stage: processingJobs.stage })
      .from(processingJobs)
      .where(eq(processingJobs.batchId, batchId)),
  )
}

export function selectLeadJobOfBatch(client: PoolClient, batchId: string) {
  return client.query<{ id: string }>(
    "SELECT id FROM public.processing_job WHERE batch_id=$1 AND stage='examine' LIMIT 1",
    [batchId],
  )
}

export function selectResearchJobOfLot(client: PoolClient, lotId: string) {
  return client.query<{ id: string }>(
    "SELECT id FROM public.processing_job WHERE subject_id=$1 AND stage='research' LIMIT 1",
    [lotId],
  )
}

export function selectJobCurrentAttempt(client: PoolClient, lineageId: string) {
  return client.query<{ attempt_id: string }>(
    'SELECT current_attempt_id AS attempt_id FROM public.processing_job WHERE id=$1',
    [lineageId],
  )
}

export function selectAnyBatchJob(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingJobs.id })
      .from(processingJobs)
      .where(eq(processingJobs.batchId, batchId))
      .limit(1),
  )
}

export function selectJobsWithSessionHistory(
  client: PoolClient,
  jobIds: readonly string[],
  batchId: string,
  configActorId: string,
  configTargetId: string,
  configTargetContextId: string,
) {
  return client.query<{ id: string }>(
    `SELECT j.id FROM public.processing_job j
      WHERE j.id=ANY($1::uuid[]) AND j.batch_id=$2 AND ${HAS_SESSION_HISTORY}`,
    [[...jobIds], batchId, configActorId, configTargetId, configTargetContextId],
  )
}

export function lockJobRow(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(processingJobColumns)
      .from(processingJobs)
      .where(eq(processingJobs.id, id))
      .for('update'),
  )
}

export function updateJobState(
  client: PoolClient,
  state:
    | 'superseded'
    | 'queued'
    | 'unclaimed'
    | 'running'
    | 'waiting_for_user'
    | 'waiting_for_login'
    | 'waiting_for_capacity'
    | 'ready'
    | 'failed'
    | 'cancelled'
    | 'interrupted',
  id: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingJobs)
      .set({ state, revision: sql`${processingJobs.revision}+1` })
      .where(eq(processingJobs.id, id)),
  )
}

export function updateActivePeerJobsState(
  client: PoolClient,
  attemptId: string,
  state:
    | 'superseded'
    | 'queued'
    | 'unclaimed'
    | 'running'
    | 'waiting_for_user'
    | 'waiting_for_login'
    | 'waiting_for_capacity'
    | 'ready'
    | 'failed'
    | 'cancelled'
    | 'interrupted',
  jobId: string,
) {
  return client.query(
    `UPDATE public.processing_job j SET state=$2, revision=j.revision+1
     FROM public.processing_attempt_lot m
     WHERE m.attempt_id=$1 AND m.job_id=j.id AND m.state='active'
       AND j.current_attempt_id=$1 AND j.id<>$3`,
    [attemptId, state, jobId],
  )
}

/** Whether this role may read jobs: deployments without Processing grant it nothing. */
export function selectJobsVisible(client: PoolClient) {
  return client.query<{ visible: boolean }>(
    "SELECT has_table_privilege('public.processing_job', 'SELECT') AS visible",
  )
}
