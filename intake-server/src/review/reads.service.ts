import type { PoolClient } from 'pg'
import {
  selectPendingPreparations,
  selectPreparationLotIds,
} from './preparation/preparations.repository.ts'
import { selectBatchReviews } from './reviews.repository.ts'
import { selectHeaderRuns } from './runs.repository.ts'

// Review's reads for other modules, which call them on their own client.

/** Up to `limit` of the actor's runs in the configured target context, the given batch's first. */
export function importHeaderRuns(
  client: PoolClient,
  config: { actorId: string; targetId: string; targetContextId: string },
  limit: number,
  batchId?: string,
) {
  return selectHeaderRuns(client, config, limit, batchId)
}

export function batchReviews(client: PoolClient, batchId: string) {
  return selectBatchReviews(client, batchId)
}

export function unapprovedPreparations(
  client: PoolClient,
  batchId: string,
  actorId: string,
  limit: number,
) {
  return selectPendingPreparations(client, batchId, actorId, limit)
}

export function preparationLotIds(client: PoolClient, preparationId: string) {
  return selectPreparationLotIds(client, preparationId)
}
