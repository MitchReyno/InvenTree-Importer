import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { createAttempt, type ProcessingConfig } from './attempts/attempts.service.ts'
import { supersedeJobAttempts } from './jobs/job-queue.service.ts'
import { MAX_JOBS_PER_BATCH } from './limits.ts'
import { fail } from './model.ts'
import { lockProcessingAttempt, requireLotJob } from './state.service.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import { reservedMediaFor } from './media.service.ts'
import {
  selectDependentSubjectIds,
  selectCurrentDependents,
} from './attempts/attempt-state.repository.ts'
import { selectAttemptDependencies } from './lanes.repository.ts'
import { updateJobContinuationAttempt } from './jobs/jobs.repository.ts'

/** Rebuild the retained downstream closure after an answer; old dependency IDs never redirect. */
export async function continueDependentJobs(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  originalAttemptId: string,
  continuationAttemptId: string,
  answerId: string,
  media: ReadonlyMap<string, LockedMediaInputs>,
) {
  const replacements = new Map([[originalAttemptId, continuationAttemptId]])
  const pending = [originalAttemptId]

  while (pending.length) {
    const completedParent = pending.shift()!
    const dependents = await selectCurrentDependents(client, completedParent, snapshot.id)

    for (const dependent of dependents) {
      if (replacements.has(dependent.id)) {
        continue
      }
      if (replacements.size > MAX_JOBS_PER_BATCH) {
        fail('processing_dependency_cycle')
      }

      const locked = await lockProcessingAttempt(client, dependent.jobId, dependent.id)
      const job = requireLotJob(locked.job)
      const attempt = locked.attempt
      const dependencyRows = await selectAttemptDependencies(client, attempt.id)
      const dependencies = dependencyRows.map(
        (dependency) =>
          replacements.get(dependency.dependencyAttemptId) ?? dependency.dependencyAttemptId,
      )

      await supersedeJobAttempts(client, job.id)
      const attemptNumber = (BigInt(attempt.number) + 1n).toString()
      const continuation = await createAttempt(
        client,
        config,
        snapshot,
        job,
        attemptNumber,
        dependencies,
        reservedMediaFor(media, job.subject_id),
        attempt.input_id,
        answerId,
      )
      await updateJobContinuationAttempt(client, continuation.attemptId, 'queued', job.id)

      replacements.set(attempt.id, continuation.attemptId)
      pending.push(attempt.id)
    }
  }
}

/** The capture batch lock serializes this graph before any Processing or media reservation lock. */
export async function continuationSubjectIds(
  client: PoolClient,
  batchId: string,
  originalAttemptId: string,
): Promise<string[]> {
  const closure = await selectDependentSubjectIds(client, originalAttemptId, batchId)
  if (closure.rows.length === 0) {
    fail('attempt_not_found', 404)
  }
  if (closure.rows.length > MAX_JOBS_PER_BATCH) {
    fail('processing_capacity')
  }
  return closure.rows.map((row) => row.subject_id)
}
