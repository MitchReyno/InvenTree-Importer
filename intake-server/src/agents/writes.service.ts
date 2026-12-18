import type { PoolClient } from 'pg'
import { insertLineageSession } from './session/sessions.repository.ts'

/** A session queued on its lineage, for a worker to claim. */
export function createQueuedSession(client: PoolClient, attemptId: string, lineageId: string) {
  return insertLineageSession(client, attemptId, 'queued', lineageId)
}
