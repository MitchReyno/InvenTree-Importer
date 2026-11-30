import { configuredInputVersion, stagePacks } from './stage-policy.ts'
import { randomUUID } from 'node:crypto'
import { groupHolding } from './lot-groups.ts'
import type { MatchStage } from './match-outcome.ts'
import type { Pool } from 'pg'
import { validate, type SessionReplacementDto } from '@invimport/contracts'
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
  REPLACEABLE_STATES,
  jobsHoldingSlots,
  pinnedProposals,
  sealedMatch,
  subjectRetired,
} from './start-fresh-eligibility.ts'
import { instructNewSession, withdrawRetiredInstructions } from '#/agents/instructions.ts'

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
        const current = await client.query<{
          revision: string
          current_attempt_id: string
          number: string
          input_id: string
          session_state: string
        }>(
          `SELECT j.revision,j.current_attempt_id,a.number,m.input_id,s.session_state
         FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
         JOIN processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=j.id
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
        const group = await groupHolding(client, jobId)
        if (!group && !REPLACEABLE_STATES.has(prior.session_state)) {
          fail('session_not_replaceable', 409)
        }
        if (!group && (await jobsHoldingSlots(client, [jobId])).size) {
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
        // A `/7` lot moves to a new session: it waits unclaimed for the next group, sealed then.
        if (lotStage && inputVersion === 'bench-intake-input/7') {
          // Only a configuration that seals `/7` claims lot groups; any other would never take it.
          if (
            configuredInputVersion(config) !== 'bench-intake-input/7' ||
            !(stagePacks as Record<string, unknown>)[profileId]
          ) {
            fail('unsupported_processing_profile', 422)
          }
          await supersedeJobAttempts(client, jobId)
          await client.query(
            `UPDATE processing_job SET current_attempt_id=NULL,state='unclaimed',unclaimed_since=now(),
               revision=revision+1 WHERE id=$1`,
            [jobId],
          )
          await instructNewSession(client, config, batchId, jobId, randomUUID())
          // Its next conversation isn't given what this one left pending for a retired group.
          await withdrawRetiredInstructions(client, jobId)
          await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
          return {
            schema_version: 'bench-intake-processing-receipt/2' as const,
            batch_id: batchId,
            job_ids: [jobId],
            attempt_ids: [],
          }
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
