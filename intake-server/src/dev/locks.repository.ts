import type { PoolClient } from 'pg'

/** The session lock one local-writer setup holds, so two starts don't designate at once. */
export function lockLocalWriterSetup(client: PoolClient, key: string) {
  return client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key])
}

export function unlockLocalWriterSetup(client: PoolClient, key: string) {
  return client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key])
}
