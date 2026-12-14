import { isSessionProfile } from './session-policy.ts'
import { awaitingFirstExamine } from './examine-evidence.ts'
import { leadInputVersion, configuredInputVersion } from './stage-policy.ts'
import type { Pool, PoolClient } from 'pg'
import { and, eq, sql } from 'drizzle-orm'
import {
  validate,
  type ProcessingStartDto,
  type ProcessingCancellationDto,
} from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { processingAttempts, processingJobs } from './schema.ts'
import { appendEvent, idempotent } from '#/db/authority.ts'
import { captureInTransaction, lockCaptureForInputs } from '#/capture/capture.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { reserveProcessingMedia, reservedMediaFor } from './media.ts'
import type { ProcessingConfig } from './attempts.ts'
import { checkJobCapacity, queueJob, supersedeJobAttempts } from './jobs.ts'
import { lotGroupOf } from './lot-groups.ts'
import { endUnclaimedLot, leaveGroup } from './lot-work.ts'
import { successorsCurrent } from './stable-identity.ts'
import { startMatchedStages } from './match/start.ts'
import { refuseWhileDraining } from './session-attempts.ts'
import { fail, stageOrder } from './model.ts'
import { commandScope, lockLane } from './scope.ts'
import { canCancelProcessingAttempt, lockProcessingAttempt, processingJobColumns } from './state.ts'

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

const SESSION_START_STAGES: readonly string[] = ['research', 'images', 'inventory']
/** A `/7` batch has no Inventory session; its lots' target comes from Match. */
const STAGE_INPUT_START_STAGES: readonly string[] = ['research', 'images']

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
        await refuseWhileDraining(client, config)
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
        const jobIds: string[] = []
        const attemptIds: string[] = []
        // Session profiles queue Research and Images as independent per-lot sessions. Reading and
        // identifying become the Examine lead session, and Inventory waits for a stable identity.
        const sessions = config.profileId !== undefined && isSessionProfile(config.profileId)
        // The batch follows its lead's sealed version, or the configuration's without a lead. A
        // profile without sessions can't run a `/7` lead's pipeline.
        const leadVersion = await leadInputVersion(client, batchId)
        const inputVersion = leadVersion ?? configuredInputVersion(config)
        if (!sessions && inputVersion === 'bench-intake-input/7') {
          fail('unsupported_processing_profile', 422)
        }
        const startStages =
          inputVersion === 'bench-intake-input/7' ? STAGE_INPUT_START_STAGES : SESSION_START_STAGES
        const stages = stageOrder.filter(
          (stage) => input.stages.includes(stage) && (!sessions || startStages.includes(stage)),
        )
        if (!stages.length) {
          fail('unsupported_processing_stage', 422)
        }
        // Inventory waits for the lot's current Research and Images results.
        if (sessions && stages.includes('inventory')) {
          for (const subjectId of input.subject_ids) {
            if (!(await successorsCurrent(client, batchId, subjectId))) {
              fail('inventory_waiting', 409)
            }
          }
        }
        // Under `/7` Match decides what may start: each lot's stage runs in the mode its outcome
        // sets, pinned to the identity Match searched, and a stage Match holds isn't started.
        if (sessions && inputVersion === 'bench-intake-input/7') {
          if (!leadVersion && (await awaitingFirstExamine(client, batchId))) {
            fail('match_waiting', 409)
          }
          const started = await startMatchedStages(
            client,
            config,
            capture.snapshot,
            input.subject_ids,
            stages,
            media,
          )
          await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
          // `/7` lots wait unclaimed for their groups, so the receipt names the jobs it accepted.
          return {
            schema_version: 'bench-intake-processing-receipt/2' as const,
            batch_id: batchId,
            ...started,
          }
        }
        await checkJobCapacity(client, batchId, input.subject_ids, stages)
        for (const subjectId of [...input.subject_ids].sort()) {
          let dependencies: string[] = []
          for (const stage of stages) {
            const attempt = await queueJob(
              client,
              config,
              capture.snapshot,
              subjectId,
              stage,
              dependencies,
              reservedMediaFor(media, subjectId),
              [],
              { inputVersion: sessions ? inputVersion : undefined },
            )
            jobIds.push(attempt.jobId)
            // Only `/7` lots wait unclaimed, and they are queued above.
            const attemptId = attempt.attemptId ?? fail('job_unclaimed', 500)
            attemptIds.push(attemptId)
            dependencies = sessions ? [] : [attemptId]
          }
        }
        await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
        return { batch_id: batchId, job_ids: jobIds, attempt_ids: attemptIds }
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
        const result = await executeDatabaseQuery(
          queryDatabase(client)
            .select(processingJobColumns)
            .from(processingJobs)
            .where(and(eq(processingJobs.batchId, batchId), eq(processingJobs.id, jobId)))
            .for('update'),
        )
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
          await executeDatabaseQuery(
            queryDatabase(client)
              .update(processingAttempts)
              .set({ state: 'cancelled' })
              .where(eq(processingAttempts.id, input.attempt_id)),
          )
        }
        await executeDatabaseQuery(
          queryDatabase(client)
            .update(processingJobs)
            .set({ state: 'cancelled', revision: sql`${processingJobs.revision}+1` })
            .where(eq(processingJobs.id, jobId)),
        )
        await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
        return { batch_id: batchId, job_ids: [jobId], attempt_ids: [input.attempt_id] }
      },
    )
  })
}

export { answerQuestion } from './answers.ts'
