import type { Client, PoolClient } from 'pg'

const writerLockName = (deploymentId: string) => `bench-stock-writer:${deploymentId}`

/** Session-level advisory lock that makes the writer connection the deployment's only writer. */
export function lockStockWriter(client: Client, deploymentId: string) {
  return client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS held', [
    writerLockName(deploymentId),
  ])
}

/**
 * The same lock until the caller's transaction ends; never waits. Held, no apply child can send, and
 * one that takes the lock afterwards sees what the transaction committed.
 */
export function tryLockStockWriterInTransaction(client: PoolClient, deploymentId: string) {
  return client.query<{ held: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS held',
    [writerLockName(deploymentId)],
  )
}

/** A round trip on the writer connection that holds the lock. */
export function pingWriterConnection(client: Client) {
  return client.query('SELECT 1')
}
