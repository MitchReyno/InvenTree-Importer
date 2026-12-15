import type { PoolClient } from 'pg'
import type { ProcessingStateDto } from '@invimport/contracts'
import { fail, type Stage } from './model.ts'
import { lockJobRow, updateActivePeerJobsState, updateJobState } from './jobs/jobs.repository.ts'
import { lockMemberAttempt, updateAttemptState } from './attempts/attempt-state.repository.ts'
import { updateLaneReleased } from './lanes.repository.ts'
import { selectActiveGroupMembership } from './lot-groups.repository.ts'
import { selectEndedGroupMember } from './attempts/attempt-lots.repository.ts'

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
  const active = await selectActiveGroupMembership(client, job.id, attempt.id)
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

/** Caller already owns batch and actor lane locks. Jobs precede attempts and questions. */
export async function lockProcessingAttempt(client: PoolClient, jobId: string, attemptId: string) {
  const jobs = await lockJobRow(client, jobId)
  const job = jobs[0] ?? fail('job_not_found', 404)

  // The job's own attempt, or a lot group's attempt it is a member of: then the attempt's input
  // is the lot's own, sealed with its membership.
  const attempts = await lockMemberAttempt(client, jobId, attemptId)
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
  await updateAttemptState(client, state, attempt.id)

  // A lot that left a group (cancelled, say) keeps its pointer to the group's attempt, but no
  // longer follows it.
  const left = await selectEndedGroupMember(client, attempt.id, job.id)
  if (job.current_attempt_id === attempt.id && !left.rowCount) {
    await updateJobState(client, state, job.id)
  }
  // A lot group's other active lots follow its attempt too.
  await updateActivePeerJobsState(client, attempt.id, state, job.id)

  if (state !== 'running') {
    await releaseProcessingLane(client, attempt.id)
  }
}

/** Exact-attempt compare prevents old settlement from releasing a newer claim. */
export async function releaseProcessingLane(client: PoolClient, attemptId: string): Promise<void> {
  await updateLaneReleased(client, attemptId)
}
