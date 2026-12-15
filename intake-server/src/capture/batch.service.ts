import type { Pool, PoolClient } from 'pg'

import { batchIdsInContext } from './batch.repository.ts'

/** The batches a processing actor works on in its target and context. */
export function contextBatchIds(
  db: Pool | PoolClient,
  scope: { actorId: string; targetId: string; targetContextId: string },
) {
  return batchIdsInContext(db, scope.actorId, scope.targetId, scope.targetContextId)
}
