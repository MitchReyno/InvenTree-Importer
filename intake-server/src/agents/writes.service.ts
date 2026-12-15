import type { PoolClient } from 'pg'
import { insertLineageSession, insertSession } from './session/sessions.repository.ts'

/** The session row of an attempt no worker session runs. */
export function createSession(client: PoolClient, attemptId: string) {
  return insertSession(client, attemptId)
}

/** A session queued on its lineage, for a worker to claim. */
export function createQueuedSession(client: PoolClient, attemptId: string, lineageId: string) {
  return insertLineageSession(client, attemptId, 'queued', lineageId)
}
