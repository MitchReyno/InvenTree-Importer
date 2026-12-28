import { leadInputProfile } from '#/processing/stage-policy.service.ts'
import { awaitingFirstExamine } from '#/processing/examine-evidence.service.ts'
import type { Pool, PoolClient } from 'pg'
import {
  validate,
  type ProcessingStartDto,
  type ProcessingCancellationDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, idempotent } from '#/db/authority.ts'
import { captureInTransaction, lockCaptureForInputs } from '#/capture/capture.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { reserveProcessingMedia } from '#/processing/media.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { supersedeJobAttempts } from './job-queue.service.ts'
import { lotGroupOf } from '#/processing/lot-groups.service.ts'
import { endUnclaimedLot, leaveGroup } from '#/processing/lot-work.service.ts'
import { startMatchedStages } from '#/processing/match/start.service.ts'
import { fail, stageOrder } from '#/processing/model.ts'
import { commandScope, lockLane } from '#/processing/scope.service.ts'
import { canCancelProcessingAttempt, lockProcessingAttempt } from '#/processing/state.service.ts'
import { lockBatchJob, updateCancelledJob } from './jobs.repository.ts'
import { updateCancelledAttempt } from '#/processing/attempts/attempts.repository.ts'

async function lockedSnapshot(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  revision?: string,
) {
  const capture = await captureInTransaction(client, config, batchId, true)
  if (capture.snapshot.archived) {
    fail('batch_archived')
  }
  if (revision && capture.snapshot.revision !== revision) {
    fail('revision_conflict', 412)
  }
  return capture
}

export async function startProcessing(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  key: string,
  input: ProcessingStartDto,
) {
  validate('ProcessingStart', input)
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    return idempotent(
      client,
      commandScope(config, 'processing_start', batchId, key),
      input,
      async () => {
        const capture = await lockCaptureForInputs(
          client,
          config,
          batchId,
          input.expected_capture_revision,
        )
        const retired = capture.snapshot.lots.filter(
          (lot) => lot.retired === true && input.subject_ids.includes(lot.id),
        )
        if (retired.length) {
          fail('subject_retired', 409)
        }
        const media = await reserveProcessingMedia(
          client,
          config,
          capture.snapshot,
          input.subject_ids,
        )
        // Account then jobs is the common processing lock order for every state mutation.
        await lockLane(client, config.actorId)
        const stages = stageOrder.filter((stage) => input.stages.includes(stage))
        // Match decides what may start: each lot's stage runs in the mode its outcome sets, pinned
        // to the identity Match searched, and a stage Match holds isn't started.
        const lead = await leadInputProfile(client, batchId)
        if (!lead && (await awaitingFirstExamine(client, batchId))) {
          fail('match_waiting', 409)
        }
        // TODO(#1051): a start with no channel secret is accepted, and its lots are never claimed.
        const started = await startMatchedStages(
          client,
          config,
          capture.snapshot,
          input.subject_ids,
          stages,
          media,
        )
        await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
        // Lots wait unclaimed for their groups, so the receipt names the jobs it accepted.
        return {
          schema_version: 'bench-intake-processing-receipt/2' as const,
          batch_id: batchId,
          ...started,
        }
      },
    )
  })
}

export async function cancelProcessing(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  jobId: string,
  key: string,
  input: ProcessingCancellationDto,
) {
  validate('ProcessingCancellation', input)
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    return idempotent(
      client,
      commandScope(config, 'processing_cancel', `${batchId}:${jobId}`, key),
      input,
      async () => {
        const capture = await lockedSnapshot(client, config, batchId)
        await lockLane(client, config.actorId)
        const result = await lockBatchJob(client, batchId, jobId)
        const job = result[0] ?? fail('not_found', 404)
        if (
          job.revision !== input.expected_revision ||
          job.current_attempt_id !== (input.attempt_id ?? null)
        ) {
          fail('stale_attempt', 412)
        }
        // An unclaimed lot has no attempt: under the batch lock the claim also takes, either this
        // cancel wins and no claim takes the job, or the claim won and the job names its attempt.
        if (input.attempt_id === undefined) {
          if (capture.snapshot.archived || !(await endUnclaimedLot(client, jobId, 'cancelled'))) {
            fail('attempt_terminal')
          }
          await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
          return {
            schema_version: 'bench-intake-processing-receipt/2' as const,
            batch_id: batchId,
            job_ids: [jobId],
            attempt_ids: [],
          }
        }
        const locked = await lockProcessingAttempt(client, jobId, input.attempt_id)
        if (
          !(await canCancelProcessingAttempt(
            client,
            locked.job,
            locked.attempt,
            capture.snapshot.archived,
          ))
        ) {
          fail('attempt_terminal')
        }
        // A lot of a group with other active lots leaves it, cancelled; the group goes on.
        const group = await lotGroupOf(client, input.attempt_id)
        const peers = group
          ? await leaveGroup(client, group, jobId, 'cancelled', 'cancelled')
          : false
        if (!peers) {
          await supersedeJobAttempts(client, jobId, 'cancelled')
          await updateCancelledAttempt(client, 'cancelled', input.attempt_id)
        }
        await updateCancelledJob(client, 'cancelled', jobId)
        await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
        return { batch_id: batchId, job_ids: [jobId], attempt_ids: [input.attempt_id] }
      },
    )
  })
}

export { answerQuestion } from '#/processing/questions/answers.service.ts'
