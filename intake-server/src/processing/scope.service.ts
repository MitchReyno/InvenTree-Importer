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

export async function lockLane(client: PoolClient, actorId: string) {
  await insertLane(client, { actorId })
  const rows = await lockActorLane(client, actorId)
  return rows[0]
}
