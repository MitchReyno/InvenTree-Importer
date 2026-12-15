import { processingHandler, runnerQualificationMatches } from '#/agents/profile.ts'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { deliverCommand } from '#/workers/delivery.service.ts'
import { acceptEnvelope } from './messages.service.ts'
import {
  claimProcessingCommand,
  interruptProcessing,
  type RestrictedResearchRunner,
} from './runner.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { fail } from './model.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import type { SupervisorFence } from '#/agents/supervisor-fence.service.ts'
import {
  selectAttemptState,
  selectDispatchableCommands,
} from './attempts/attempt-state.repository.ts'
import { selectLaneHeldByAttempt } from './lanes.repository.ts'

/** Queued commands dispatched per pass. */
const DISPATCH_BATCH_SIZE = 10

/** Scheduler delivery is payload-bound; account/attempt authority is checked again by the worker. */
export async function dispatchProcessingCommands(
  pool: Pool,
  scheduler: DBOSClient,
  config: ProcessingConfig,
) {
  const actualHandlerVersion = processingHandler(config.profileId)
  const pending = await transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    return selectDispatchableCommands(
      client,
      config.actorId,
      config.targetId,
      config.targetContextId,
      actualHandlerVersion,
      DISPATCH_BATCH_SIZE,
    )
  })

  for (const command of pending) {
    await deliverCommand(pool, scheduler, command.commandId)
  }

  return pending.length
}

/** No provider is constructed here. The caller supplies one already-qualified restricted adapter. */
export async function executeProcessingCommand(
  pool: Pool,
  config: ProcessingConfig,
  workflowId: string,
  payload: unknown,
  runner: RestrictedResearchRunner,
  fence?: SupervisorFence,
) {
  if (!runnerQualificationMatches(runner.profileId, runner.qualification)) {
    fail('unsupported_runner_profile', 422)
  }
  const actualHandlerVersion = processingHandler(runner.profileId)

  const command = await claimProcessingCommand(
    pool,
    config,
    workflowId,
    payload,
    actualHandlerVersion,
    fence,
  )
  if (!command) {
    // Recovery never replays an already claimed native session or substitutes a newer attempt.
    return { state: 'not_claimed' }
  }

  const { channelToken, ...runnerInput } = command
  try {
    await runner.run(runnerInput, async (message) => {
      await acceptEnvelope(pool, config, channelToken, message)
    })
  } catch (error) {
    if (error instanceof ResearchReapPendingError) {
      fail('research_reap_unconfirmed', 503)
    }
    // The adapter has returned/failed. Raw provider errors and source text stay out of public errors.
    await interruptProcessing(pool, config, command.payload.attempt_id)
    fail('research_runner_interrupted')
  }

  const attempts = await selectAttemptState(pool, command.payload.attempt_id)
  const lanes = await selectLaneHeldByAttempt(pool, config.actorId, command.payload.attempt_id)
  if (attempts.rows[0]?.state === 'running' || lanes.rowCount) {
    await interruptProcessing(pool, config, command.payload.attempt_id)
    fail('research_runner_missing_terminal')
  }

  return { state: attempts.rows[0]?.state ?? 'interrupted' }
}
