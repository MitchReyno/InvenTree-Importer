import type { Client } from 'pg'

/** Session-level advisory lock that makes the writer connection the deployment's only writer. */
export function lockStockWriter(client: Client, deploymentId: string) {
  return client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS held', [
    `bench-stock-writer:${deploymentId}`,
  ])
}

/** A round trip on the writer connection that holds the lock. */
export function pingWriterConnection(client: Client) {
  return client.query('SELECT 1')
}
