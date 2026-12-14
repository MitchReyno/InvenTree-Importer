import type { Client, PoolClient } from 'pg'

/** The target's session-level activation lock, taken without waiting. */
export async function tryLockActivation(client: PoolClient, key: string) {
  return client.query<{ held: boolean }>(
    'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS held',
    [key],
  )
}

/** Releases every advisory lock the session holds. */
export async function unlockActivation(client: PoolClient) {
  return client.query('SELECT pg_advisory_unlock_all()')
}

/** This invocation's own identity lock, which proves another login reaches the same database. */
export async function lockActivationIdentity(client: PoolClient, identityKey: string) {
  return client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [identityKey])
}

/** Free only when the probing login reaches another database than the identity lock's. */
export async function tryLockActivationIdentity(client: Client, key: string) {
  return client.query<{ free: boolean }>(
    'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS free',
    [key],
  )
}
