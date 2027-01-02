import type { PoolClient } from 'pg'

/** The session lock one credential command's identity holds while it runs. */
export function tryLockCredentialCommand(client: PoolClient, identity: string) {
  return client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
    [identity],
  )
}

export function unlockCredentialCommand(client: PoolClient, identity: string) {
  return client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [identity])
}
