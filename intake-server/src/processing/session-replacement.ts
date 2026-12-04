import { queueLotWork } from './lot-work.ts'
import type { MatchStage } from './match-outcome.ts'
import type { Pool, PoolClient } from 'pg'
import { validate, type SealedMatchDto, type SessionReplacementDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, idempotent } from '#/db/authority.ts'
import { lockCaptureForInputs } from '#/capture/repository.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { lockBatchMediaInputs } from '#/media/locked-inputs.ts'
import type { ProcessingConfig } from './attempts.ts'
import { reserveProcessingMedia, reservedMediaFor } from './media.ts'
import { commandScope, lockLane } from './scope.ts'
import { fail } from './model.ts'
import { isSessionProfile } from './session-policy.ts'
import { batchInputVersion } from './stage-policy.ts'
import { createSessionAttempt, prepareSessionAttempt } from './session-attempts.ts'
import { pinnedIdentityCurrent, successorsCurrent } from './stable-identity.ts'
import { matchGate } from './match/gate.ts'
import { effectiveMatch, restartIdentity } from './match/modes.ts'
import { supersedeJobAttempts } from './supersede.ts'
import {
  replaceableSession,
  preclaimRestartRefusal,
  jobsHoldingSlots,
  pinnedProposals,
  sealedMatch,
  subjectRetired,
} from './start-fresh-eligibility.ts'
import { instructNewSession } from '#/agents/instructions.ts'

/** The next group claims and seals the restarted lot under a fresh queue generation. */
async function restartLot(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  streamId: string,
  job: { id: string; subject_id: string; stage: MatchStage },
  match?: SealedMatchDto,
  previousAttempt?: string,
) {
  await queueLotWork(client, config, batchId, job, { requeue: true, retryMatch: match })
  // Queueing ended this membership under the lane lock. Peers keep their conversation;
  // only a group that lost its final lot must stop before this lot is claimed again.
  await client.query(
    `INSERT INTO public.processing_lot_restart(job_id,wait_for_attempt_id)
     VALUES($1, (SELECT s.attempt_id FROM public.agent_slot s
       WHERE s.attempt_id=$2 AND NOT EXISTS (
         SELECT 1 FROM public.processing_attempt_lot m WHERE m.attempt_id=s.attempt_id AND m.state='active')))`,
    [job.id, previousAttempt ?? null],
  )
  await appendEvent(client, streamId, 'processing_changed', { batch_id: batchId })
  return {
    schema_version: 'bench-intake-processing-receipt/2' as const,
    batch_id: batchId,
    job_ids: [job.id],
    attempt_ids: [],
  }
}

/** Explicit replacement retains the lineage, inbox cursor and historical attempt effects. */
export async function replaceSession(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  jobId: string,
  key: string,
  input: SessionReplacementDto,
) {
  validate('SessionReplacement', input)
  const profileId = config.profileId
  if (!profileId || !isSessionProfile(profileId)) {
    fail('unsupported_processing_profile', 422)
  }
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    return idempotent(
      client,
      commandScope(config, 'session_replace', `${batchId}:${jobId}`, key),
      input,
      async () => {
        const capture = await lockCaptureForInputs(
          client,
          config,
          batchId,
          input.expected_capture_revision,
        )
        const found = await client.query<{
          subject_id: string | null
          stage: 'examine' | 'research' | 'images' | 'inventory'
        }>('SELECT subject_id,stage FROM processing_job WHERE id=$1 AND batch_id=$2', [
          jobId,
          batchId,
        ])
        const job = found.rows[0] ?? fail('not_found', 404)
        if (subjectRetired(capture.snapshot, job.subject_id)) {
          fail('subject_retired', 409)
        }
        const lead = job.stage === 'examine' && job.subject_id === null
        const media = lead
          ? await lockBatchMediaInputs(client, config, batchId)
          : reservedMediaFor(
              await reserveProcessingMedia(client, config, capture.snapshot, [job.subject_id!]),
              job.subject_id!,
            )
        await lockLane(client, config.actorId)
        if (input.attempt_id === null) {
          const locked = await client.query<{
            revision: string
            state: string
            current_attempt_id: string | null
            retry_match: SealedMatchDto | null
          }>(
            'SELECT revision,state,current_attempt_id,retry_match FROM processing_job WHERE id=$1 FOR UPDATE',
            [jobId],
          )
          const row = locked.rows[0]
          if (row.revision !== input.expected_revision || row.current_attempt_id !== null) {
            fail('stale_attempt', 412)
          }
          if (
            row.state !== 'failed' ||
            !job.subject_id ||
            (job.stage !== 'images' && job.stage !== 'research') ||
            (await batchInputVersion(client, config, batchId)) !== 'bench-intake-input/7'
          ) {
            return fail('session_not_replaceable', 409)
          }
          if ((await jobsHoldingSlots(client, [jobId])).size) {
            fail('session_reap_pending', 409)
          }
          const reason = await preclaimRestartRefusal(
            client,
            config,
            job.subject_id,
            job.stage,
            await batchInputVersion(client, config, batchId),
          )
          if (reason) {
            fail(reason, 409)
          }
          const { pins } = await restartIdentity(client, job.subject_id, [])
          await prepareSessionAttempt(
            client,
            config,
            profileId,
            capture.snapshot,
            { id: jobId, ...job },
            media,
            {
              pinnedProposalIds: pins,
              inputVersion: 'bench-intake-input/7',
              superseding: true,
              match: row.retry_match ?? undefined,
            },
          )
          return restartLot(
            client,
            config,
            batchId,
            capture.streamId,
            {
              id: jobId,
              subject_id: job.subject_id,
              stage: job.stage,
            },
            row.retry_match ?? undefined,
          )
        }
        const current = await client.query<{
          revision: string
          current_attempt_id: string
          number: string
          input_id: string
          grouped: boolean
          membership_state: string | null
          session_state: string
        }>(
          `SELECT j.revision,j.current_attempt_id,a.number,w.input_id,s.session_state,
                w.group_lineage_id IS NOT NULL AS grouped, w.membership_state
         FROM processing_job j JOIN processing_lot_work w ON w.job_id=j.id
         JOIN processing_attempt a ON a.id=w.attempt_id
         JOIN agent_session s ON s.attempt_id=a.id
         WHERE j.id=$1 AND j.batch_id=$2 FOR UPDATE OF j,a`,
          [jobId, batchId],
        )
        const prior = current.rows[0] ?? fail('not_found', 404)
        if (
          prior.revision !== input.expected_revision ||
          prior.current_attempt_id !== input.attempt_id
        ) {
          fail('stale_attempt', 412)
        }
        // A lot a group holds leaves it for a new session whatever the group is doing; the group
        // keeps its slot and its other lots.
        if (!replaceableSession(prior.grouped, prior.membership_state, prior.session_state)) {
          fail('session_not_replaceable', 409)
        }
        if ((await jobsHoldingSlots(client, [jobId])).size) {
          fail('session_reap_pending', 409)
        }
        if (
          job.stage === 'inventory' &&
          !(await successorsCurrent(client, batchId, job.subject_id!))
        ) {
          fail('inventory_waiting', 409)
        }
        const inputs = await client.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
          'SELECT manifest_bytes,manifest_digest FROM processing_input WHERE id=$1',
          [prior.input_id],
        )
        const inputRow = inputs.rows[0] ?? fail('processing_input_missing', 409)
        // The lot's identity now, with the amendments merged since, and the mode the attempt
        // works in now: one a `match` item gave it replaces the sealed one.
        const restart = await restartIdentity(client, job.subject_id, pinnedProposals(inputRow))
        const pinned = restart.pins
        const effective = await effectiveMatch(
          client,
          prior.current_attempt_id,
          sealedMatch(inputRow),
          job.subject_id ?? undefined,
        )
        const match =
          effective && restart.identityRevision
            ? { ...effective, identity_revision: restart.identityRevision }
            : effective
        if (!(await pinnedIdentityCurrent(client, pinned))) {
          fail('identity_waiting', 409)
        }
        // The replacement follows the batch's lead's sealed version, not the configuration.
        const inputVersion = await batchInputVersion(client, config, batchId)
        // A `/7` lot stage restarts only while Match allows it under the outcome it was sealed
        // with; one sealed without a Match outcome goes through Match first.
        const lotStage =
          job.subject_id !== null && (job.stage === 'research' || job.stage === 'images')
        if (
          lotStage &&
          (match?.outcome
            ? !(
                await matchGate(
                  client,
                  job.subject_id!,
                  job.stage as MatchStage,
                  match,
                  inputVersion,
                )
              ).allowed
            : inputVersion === 'bench-intake-input/7')
        ) {
          fail('match_waiting', 409)
        }
        // Every refusal comes before the first write, so a refused replacement supersedes nothing.
        const prepared = await prepareSessionAttempt(
          client,
          config,
          profileId,
          capture.snapshot,
          { id: jobId, ...job },
          media,
          // Sealed before the prior attempt is superseded below, as the brief shows it.
          { pinnedProposalIds: pinned, inputVersion, superseding: true, match },
        )
        // A `/7` lot moves to a new session: it waits unclaimed for the next group, sealed then.
        if (lotStage && inputVersion === 'bench-intake-input/7') {
          return restartLot(
            client,
            config,
            batchId,
            capture.streamId,
            {
              id: jobId,
              subject_id: job.subject_id!,
              stage: job.stage as MatchStage,
            },
            match,
            prior.grouped ? prior.current_attempt_id : undefined,
          )
        }
        await supersedeJobAttempts(client, jobId)
        const attempt = await createSessionAttempt(
          client,
          config,
          profileId,
          capture.snapshot,
          { id: jobId, ...job },
          (BigInt(prior.number) + 1n).toString(),
          media,
          prior.input_id,
          { pinnedProposalIds: pinned, prepared, inputVersion, match },
        )
        await client.query(
          "UPDATE processing_job SET current_attempt_id=$2,state='queued',revision=revision+1 WHERE id=$1",
          [jobId, attempt.attemptId],
        )
        // The replacement starts a new conversation, so it needs the instructions again.
        await instructNewSession(client, config, batchId, jobId, attempt.attemptId)
        await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
        return { batch_id: batchId, job_ids: [jobId], attempt_ids: [attempt.attemptId] }
      },
    )
  })
}
