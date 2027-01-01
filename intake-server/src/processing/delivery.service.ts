import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { deliverCommand } from '#/workers/delivery.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { selectDispatchableCommands } from './attempts/attempt-state.repository.ts'
import { sessionHandlerVersion } from './sessions/session-policy.ts'

/** Queued commands dispatched per pass. */
const DISPATCH_BATCH_SIZE = 10

/** Scheduler delivery is payload-bound; account/attempt authority is checked again by the worker. */
export async function dispatchProcessingCommands(
  pool: Pool,
  scheduler: DBOSClient,
  config: ProcessingConfig,
) {
  const pending = await transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    return selectDispatchableCommands(
      client,
      config.actorId,
      config.targetId,
      config.targetContextId,
      sessionHandlerVersion,
      DISPATCH_BATCH_SIZE,
    )
  })

  for (const command of pending) {
    await deliverCommand(pool, scheduler, command.commandId)
  }

  return pending.length
}
