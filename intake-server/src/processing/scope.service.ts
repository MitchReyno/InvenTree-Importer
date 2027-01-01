import type { PoolClient } from 'pg'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { insertLane, lockActorLane } from './lanes.repository.ts'

export function commandScope(
  config: ProcessingConfig,
  action: string,
  resource: string,
  key: string,
) {
  return {
    actorId: config.actorId,
    action,
    resourceKey: `${config.targetId}:${config.targetContextId}:${resource}`,
    key,
  }
}

/** Serialises the actor's Start, Cancel and Start fresh until the transaction ends. */
export async function lockLane(client: PoolClient, actorId: string) {
  await insertLane(client, { actorId })
  await lockActorLane(client, actorId)
}
