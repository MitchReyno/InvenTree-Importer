import type { SealedMatchDto } from '@invimport/contracts'
import type { Pool, PoolClient } from 'pg'
import type { LotGroupStage, UnclaimedEnd } from '#/processing/model.ts'

export function updateReadyJobWaiting(
  client: PoolClient,
  memberJobId: string,
  attemptId: string,
  state: 'waiting_for_user',
) {
  return client.query(
    `UPDATE public.processing_job SET state=$3
       WHERE id=$1 AND current_attempt_id=$2 AND state='ready'`,
    [memberJobId, attemptId, state],
  )
}

export function selectJobSubject(client: PoolClient, jobId: string) {
  return client.query<{ subject_id: string }>(
    'SELECT subject_id FROM public.processing_job WHERE id=$1',
    [jobId],
  )
}

export function selectUnclaimedBatchStages(
  pool: Pool,
  configActorId: string,
  configTargetId: string,
  configTargetContextId: string,
) {
  return pool.query<{ batch_id: string; stage: LotGroupStage }>(
    `SELECT j.batch_id, j.stage FROM public.processing_job j
       JOIN public.capture_batch b ON b.id=j.batch_id
       WHERE j.state='unclaimed' AND j.stage IN ('research','images') AND NOT b.archived
         AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
         AND NOT EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id=j.batch_id)
       GROUP BY j.batch_id, j.stage ORDER BY min(j.unclaimed_since), j.batch_id, j.stage`,
    [configActorId, configTargetId, configTargetContextId],
  )
}

export function selectAnyUnclaimedJob(
  client: PoolClient,
  batchId: string,
  stage: 'research' | 'images',
) {
  return client.query(
    `SELECT 1 FROM public.processing_job WHERE batch_id=$1 AND stage=$2 AND state='unclaimed' LIMIT 1`,
    [batchId, stage],
  )
}

/** Whether any of the stage's unclaimed jobs joined its queue within the last `quietMs`. */
export function selectRecentlyUnclaimedJob(
  client: PoolClient,
  batchId: string,
  stage: 'research' | 'images',
  quietMs: number,
) {
  return client.query(
    `SELECT 1 FROM public.processing_job
     WHERE batch_id=$1 AND stage=$2 AND state='unclaimed'
       AND unclaimed_since > now() - $3::double precision * interval '1 millisecond'
     LIMIT 1`,
    [batchId, stage, quietMs],
  )
}

export function lockUnclaimedJobs(client: PoolClient, map: string[]) {
  return client.query(
    `SELECT 1 FROM public.processing_job WHERE id = ANY($1::uuid[]) AND state='unclaimed'
     ORDER BY id FOR UPDATE`,
    [map],
  )
}

export function selectLotSuccessorJobs(client: PoolClient, lotId: string) {
  return client.query<{ id: string }>(
    `SELECT j.id FROM public.processing_job j JOIN public.capture_batch b ON b.id=j.batch_id
     WHERE j.subject_id=$1 AND j.stage IN ('research','images') AND NOT b.archived`,
    [lotId],
  )
}

export function updateJobUnclaimed(
  client: PoolClient,
  jobId: string,
  retryMatch: {
    identity_revision?: string | undefined
    binding?:
      | {
          draft: string | null
          part_subject_id: string | null
          operator: boolean
          part_pk: string | null
        }
      | undefined
    mode:
      | { mode: 'identify'; stage: 'research' }
      | { mode: 'full'; stage: 'research' }
      | { mode: 'gaps'; stage: 'research'; fields: ('parameters' | 'datasheet')[] }
      | { mode: 'full'; stage: 'images' }
      | { mode: 'stock'; stage: 'images'; part_image: boolean }
    outcome: {
      revision: string
      basis:
        | { kind: 'clear' }
        | {
            kind: 'decision'
            decision: 'new_part' | 'fill_gaps' | 'add_stock' | 'already_imported'
          }
        | { kind: 'identify' }
    } | null
  } | null,
  stepInstructions: string | null,
  state: 'unclaimed',
) {
  return client.query<{ generation: string }>(
    `UPDATE public.processing_job SET current_attempt_id=NULL, state=$4,
         unclaimed_since=now(), queue_generation=queue_generation+1, retry_match=$2,
         step_instructions=$3, revision=revision+1
       WHERE id=$1 RETURNING queue_generation::text AS generation`,
    [jobId, retryMatch, stepInstructions, state],
  )
}

export function insertUnclaimedJob(
  client: PoolClient,
  jobId: string,
  batchId: string,
  jobSubjectId: string,
  jobStage: 'research' | 'images',
  stepInstructions: string | null,
  state: 'unclaimed',
  queueGeneration: number,
) {
  return client.query(
    `INSERT INTO public.processing_job(id,batch_id,subject_id,stage,current_attempt_id,state,
         unclaimed_since,queue_generation,step_instructions)
       VALUES($1,$2,$3,$4,NULL,$6,now(),$7,$5)`,
    [jobId, batchId, jobSubjectId, jobStage, stepInstructions, state, queueGeneration],
  )
}

export function updateUnclaimedJobEnded(
  client: PoolClient,
  jobId: string,
  state: UnclaimedEnd,
  generation: string | null,
) {
  return client.query(
    `UPDATE public.processing_job SET state=$2, unclaimed_since=NULL, revision=revision+1
     WHERE id=$1 AND state='unclaimed' AND ($3::bigint IS NULL OR queue_generation=$3::bigint)`,
    [jobId, state, generation],
  )
}

/** The attempt a lot failed while queued is shown by: its last, when that one's session failed. */
export function updateFailedJobAttempt(client: PoolClient, jobId: string, attemptId: string) {
  return client.query(
    `UPDATE public.processing_job SET current_attempt_id=$2
     WHERE id=$1 AND state='failed' AND current_attempt_id IS NULL`,
    [jobId, attemptId],
  )
}

export function selectUnclaimedLotJobs(
  client: PoolClient,
  lotId: string,
  stages: readonly string[],
) {
  return client.query<{ id: string }>(
    `SELECT id FROM public.processing_job WHERE subject_id=$1 AND stage = ANY($2::text[])
       AND state='unclaimed'`,
    [lotId, [...stages]],
  )
}

export function updateJobClaimed(
  client: PoolClient,
  attemptId: string,
  entryJobId: string,
  entryGeneration: string,
  state: 'queued',
) {
  return client.query(
    `UPDATE public.processing_job SET current_attempt_id=$1, state=$4, unclaimed_since=NULL,
         revision=revision+1
       WHERE id=$2 AND state='unclaimed' AND queue_generation=$3::bigint`,
    [attemptId, entryJobId, entryGeneration, state],
  )
}

export function updateLeavingJobState(
  client: PoolClient,
  jobId: string,
  groupAttemptId: string,
  jobState: 'superseded' | 'ready' | 'failed' | 'cancelled',
) {
  return client.query(
    `UPDATE public.processing_job SET state=$3, revision=revision+1
     WHERE id=$1 AND current_attempt_id=$2 AND (state NOT IN ('superseded','cancelled','failed','ready')
       OR (state='failed' AND $3='ready'))`,
    [jobId, groupAttemptId, jobState],
  )
}

/** A lot its group finished, still Done, whose stage can't go on without Start fresh. */
export function updateFinishedJobFailed(
  client: PoolClient,
  jobId: string,
  attemptId: string,
  state: 'failed',
) {
  return client.query(
    `UPDATE public.processing_job SET state=$3, revision=revision+1
     WHERE id=$1 AND current_attempt_id=$2 AND state='ready'`,
    [jobId, attemptId, state],
  )
}

export function updateDetachedJobSuperseded(
  client: PoolClient,
  jobId: string,
  state: 'superseded',
) {
  return client.query(
    `UPDATE public.processing_job j SET state=$2, revision=j.revision+1
     FROM public.processing_lot_work w
     WHERE w.job_id=j.id AND j.id=$1 AND w.membership_state IS DISTINCT FROM 'active'
       AND j.state NOT IN ('superseded','cancelled','failed','ready','unclaimed')`,
    [jobId, state],
  )
}

export function selectJobSubjectStage(client: PoolClient, jobId: string, batchId: string) {
  return client.query<{
    subject_id: string | null
    stage: 'examine' | 'research' | 'images'
  }>('SELECT subject_id,stage FROM processing_job WHERE id=$1 AND batch_id=$2', [jobId, batchId])
}

export function lockJobQueueState(client: PoolClient, jobId: string) {
  return client.query<{
    revision: string
    state: string
    current_attempt_id: string | null
    retry_match: SealedMatchDto | null
  }>(
    'SELECT revision,state,current_attempt_id,retry_match FROM processing_job WHERE id=$1 FOR UPDATE',
    [jobId],
  )
}

export function updateJobQueuedAttempt(
  client: PoolClient,
  jobId: string,
  attemptAttemptId: `${string}-${string}-${string}-${string}-${string}`,
  state: 'queued',
) {
  return client.query(
    'UPDATE processing_job SET current_attempt_id=$2,state=$3,revision=revision+1 WHERE id=$1',
    [jobId, attemptAttemptId, state],
  )
}

/** Takes the batch and stage's lot-claim lock for this transaction, if no one holds it. */
export function tryLockLotClaim(client: PoolClient, batchId: string, stage: string) {
  return client.query<{ free: boolean }>(
    `SELECT pg_try_advisory_xact_lock(hashtextextended('bench-lot-claim/1:' || $1 || ':' || $2, 0)) AS free`,
    [batchId, stage],
  )
}
