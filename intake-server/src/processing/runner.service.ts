import { nativeHandlerVersion } from '#/agents/policy.ts'
import type { Pool } from 'pg'
import type {
  ProcessingEnvelopeDto,
  ProcessingInputDto,
  ProcessingCommandDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { appendEvent } from '#/db/authority.ts'
import { lockCaptureForInputSettlement } from '#/capture/capture.service.ts'
import { lockLane } from './scope.service.ts'
import { channelToken, type ProcessingConfig } from './attempts/attempts.service.ts'
import {
  fail,
  mediaHandlerVersion,
  mediaProfileId,
  researchHandlerVersion,
  sealed,
  type SelectedProcessingProfile,
} from './model.ts'
import { loadProcessingAuthority, processingInputIsCurrent } from './authority.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { lockProcessingMediaCurrency } from './media.service.ts'
import { lockProcessingAttempt, transitionAttempt, releaseProcessingLane } from './state.service.ts'
import { processingDependencyStatus } from './dependencies.service.ts'
import { requireSupervisorFence, type SupervisorFence } from '#/agents/supervisor-fence.service.ts'
import { selectCommand } from '#/db/command.repository.ts'
import { selectCommandAttempt } from './attempts/attempts.repository.ts'
import { updateLaneAttempt } from './lanes.repository.ts'

export interface ResearchInput {
  payload: ProcessingCommandDto
  manifest: ProcessingInputDto
  instructions: string
}

export interface ResearchCommand extends ResearchInput {
  /** Coordinator-only channel capability. Never pass it into a provider adapter or public DTO. */
  channelToken: string
}

export interface RestrictedResearchRunner {
  qualification: 'fixture_only' | 'native_unverified'
  profileId: SelectedProcessingProfile
  run(
    command: ResearchInput,
    emit: (message: ProcessingEnvelopeDto) => Promise<void>,
  ): Promise<void>
}

/**
 * Claims one actor lane and verifies actual retained bytes before returning bounded staged input.
 * The `/1` agent worker passes its supervisor fence, so it claims nothing once it lost its lock.
 */
export async function claimProcessingCommand(
  pool: Pool,
  config: ProcessingConfig,
  workflowId: string,
  payload: unknown,
  actualHandlerVersion: string,
  fence?: SupervisorFence,
): Promise<ResearchCommand | null> {
  if (
    ![mediaHandlerVersion, researchHandlerVersion, nativeHandlerVersion].includes(
      actualHandlerVersion,
    )
  ) {
    fail('worker_version_conflict')
  }
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    // Before any row lock: a `/1` worker that lost its lock claims no lane.
    await requireSupervisorFence(client, fence, 'ownership')
    const matchingCommands = await selectCommand(client, workflowId)
    const found = matchingCommands[0]
    if (!found) {
      fail('command_missing', 404)
    }
    const attempts = await selectCommandAttempt(client, found.id)
    const ref = attempts[0]
    if (!ref) {
      fail('attempt_not_found', 404)
    }
    const retained = await loadProcessingAuthority(client, config, ref.id)
    if (canonical(payload) !== canonical(retained.payload)) {
      fail('payload_conflict')
    }
    if (
      retained.manifest.profile_id !== (config.profileId ?? mediaProfileId) ||
      retained.payload.handler_version !== actualHandlerVersion
    ) {
      fail('worker_version_conflict')
    }
    const token = channelToken(config, ref.id)
    const channelMatches = sealed(token).digest.equals(retained.row.channelDigest)
    if (!channelMatches) {
      fail('processing_channel_binding_mismatch', 503)
    }
    const capture = await lockCaptureForInputSettlement(client, config, retained.row.batchId)
    const media = await lockProcessingMediaCurrency(
      client,
      config,
      capture.snapshot,
      retained.manifest.subject_id,
    )
    const lane = await lockLane(client, config.actorId)
    const { job, attempt } = await lockProcessingAttempt(client, retained.row.jobId, ref.id)
    if (job.current_attempt_id !== attempt.id || attempt.state !== 'queued') {
      return null
    }
    const dependencies = await processingDependencyStatus(client, config, retained)
    if (
      capture.snapshot.archived ||
      !dependencies.current ||
      !media.available ||
      !processingInputIsCurrent(
        retained.manifest,
        capture.snapshot,
        media.inputs,
        config.approvedSourceUrls,
      )
    ) {
      await transitionAttempt(client, job, attempt, 'superseded')
      await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: job.batch_id })
      return null
    }
    if (lane.attempt_id || !dependencies.ready) {
      return null
    }
    await updateLaneAttempt(client, attempt.id, config.actorId)
    await transitionAttempt(client, job, attempt, 'running')
    await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: job.batch_id })
    return {
      payload: retained.payload,
      manifest: retained.manifest,
      instructions: retained.row.instructionBytes.toString('utf8'),
      channelToken: token,
    }
  })
}

/** Restart never revives a prior process or native permission callback; explicit new attempt required. */
export async function interruptProcessing(pool: Pool, config: ProcessingConfig, attemptId: string) {
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    const { row } = await loadProcessingAuthority(client, config, attemptId)
    const capture = await lockCaptureForInputSettlement(client, config, row.batchId)
    const lane = await lockLane(client, config.actorId)
    const { job, attempt } = await lockProcessingAttempt(client, row.jobId, row.id)
    if (attempt.state !== 'running' && lane.attempt_id !== attempt.id) {
      return
    }
    if (attempt.state === 'running') {
      await transitionAttempt(client, job, attempt, 'interrupted')
    } else {
      await releaseProcessingLane(client, attempt.id)
    }
    await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: row.batchId })
  })
}

export { acceptEnvelope } from './messages.service.ts'
