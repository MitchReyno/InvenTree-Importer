import type { PoolClient } from 'pg'
import { and, eq, sql } from 'drizzle-orm'
import type { ProcessingStateDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { fail, type Stage } from './model.ts'
import {
  processingAttemptLots,
  processingAttempts,
  processingJobs,
  processingLanes,
} from './schema.ts'

type State = ProcessingStateDto

const cancellableStates = new Set<State>([
  'queued',
  'running',
  'waiting_for_user',
  'waiting_for_login',
  'waiting_for_capacity',
  'interrupted',
])

/** Shared action projection and mutation policy; expected revision remains a separate authority check. */
export async function canCancelProcessingAttempt(
  client: PoolClient,
  job: { id: string; current_attempt_id: string | null; state: State },
  attempt: { id: string; state: State },
  archived: boolean,
): Promise<boolean> {
  if (archived || job.current_attempt_id !== attempt.id || !cancellableStates.has(job.state)) {
    return false
  }
  if (cancellableStates.has(attempt.state)) {
    return true
  }
  // A group can finish a turn while its unfinished member is parked behind a Match hold.
  if (attempt.state !== 'ready' || job.state !== 'waiting_for_user') {
    return false
  }
  const active = await client.query(
    `SELECT 1 FROM public.processing_lot_work WHERE job_id=$1 AND attempt_id=$2
     AND group_lineage_id IS NOT NULL AND membership_state='active'`,
    [job.id, attempt.id],
  )
  return active.rowCount === 1
}

export interface ProcessingJobRow {
  id: string
  batch_id: string
  /** Null only for the batch-level Examine lead job. */
  subject_id: string | null
  stage: Stage | 'examine'
  revision: string
  /** Null only while a `/7` lot job waits unclaimed, and in the ends reached from there. */
  current_attempt_id: string | null
  state: State
}

/** A per-lot job: every stage except the batch-level Examine lead job. */
export type ProcessingLotJobRow = ProcessingJobRow & { subject_id: string; stage: Stage }

/** Paths that predate the lead job refuse it rather than assume a subject. */
export function requireLotJob<T extends ProcessingJobRow>(job: T): T & ProcessingLotJobRow {
  if (job.subject_id === null || job.stage === 'examine') {
    fail('unsupported_processing_stage', 422)
  }
  return job as T & ProcessingLotJobRow
}

export interface ProcessingAttemptRow {
  id: string
  batch_id: string
  job_id: string
  number: string
  input_id: string
  command_id: string
  state: State
  last_sequence: string
}

export const processingJobColumns = {
  id: processingJobs.id,
  batch_id: processingJobs.batchId,
  subject_id: processingJobs.subjectId,
  stage: processingJobs.stage,
  revision: sql<string>`${processingJobs.revision}::text`,
  current_attempt_id: processingJobs.currentAttemptId,
  state: processingJobs.state,
}

const processingAttemptColumns = {
  id: processingAttempts.id,
  batch_id: processingAttempts.batchId,
  job_id: processingAttempts.jobId,
  number: sql<string>`${processingAttempts.number}::text`,
  input_id: processingAttempts.inputId,
  command_id: processingAttempts.commandId,
  state: processingAttempts.state,
  last_sequence: sql<string>`${processingAttempts.lastSequence}::text`,
}

/** Caller already owns batch and actor lane locks. Jobs precede attempts and questions. */
export async function lockProcessingAttempt(client: PoolClient, jobId: string, attemptId: string) {
  const jobs = await executeDatabaseQuery(
    queryDatabase(client)
      .select(processingJobColumns)
      .from(processingJobs)
      .where(eq(processingJobs.id, jobId))
      .for('update'),
  )
  const job = jobs[0] ?? fail('job_not_found', 404)

  // The job's own attempt, or a lot group's attempt it is a member of: then the attempt's input
  // is the lot's own, sealed with its membership.
  const attempts = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ ...processingAttemptColumns, input_id: processingAttemptLots.inputId })
      .from(processingAttempts)
      .innerJoin(
        processingAttemptLots,
        and(
          eq(processingAttemptLots.attemptId, processingAttempts.id),
          eq(processingAttemptLots.jobId, jobId),
        ),
      )
      .where(eq(processingAttempts.id, attemptId))
      .for('update', { of: processingAttempts }),
  )
  const attempt = attempts[0] ?? fail('attempt_not_found', 404)

  return { job, attempt }
}

/** Update only the selected projection. Old attempts never redirect current job state. */
export async function transitionAttempt(
  client: PoolClient,
  job: ProcessingJobRow,
  attempt: ProcessingAttemptRow,
  state: State,
) {
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(processingAttempts)
      .set({ state })
      .where(eq(processingAttempts.id, attempt.id)),
  )

  // A lot that left a group (cancelled, say) keeps its pointer to the group's attempt, but no
  // longer follows it.
  const left = await client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
     JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id
     WHERE m.attempt_id=$1 AND m.job_id=$2 AND m.state<>'active'`,
    [attempt.id, job.id],
  )
  if (job.current_attempt_id === attempt.id && !left.rowCount) {
    await executeDatabaseQuery(
      queryDatabase(client)
        .update(processingJobs)
        .set({ state, revision: sql`${processingJobs.revision}+1` })
        .where(eq(processingJobs.id, job.id)),
    )
  }
  // A lot group's other active lots follow its attempt too.
  await client.query(
    `UPDATE public.processing_job j SET state=$2, revision=j.revision+1
     FROM public.processing_attempt_lot m
     WHERE m.attempt_id=$1 AND m.job_id=j.id AND m.state='active'
       AND j.current_attempt_id=$1 AND j.id<>$3`,
    [attempt.id, state, job.id],
  )

  if (state !== 'running') {
    await releaseProcessingLane(client, attempt.id)
  }
}

/** Exact-attempt compare prevents old settlement from releasing a newer claim. */
export async function releaseProcessingLane(client: PoolClient, attemptId: string): Promise<void> {
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(processingLanes)
      .set({ attemptId: null })
      .where(eq(processingLanes.attemptId, attemptId)),
  )
}
