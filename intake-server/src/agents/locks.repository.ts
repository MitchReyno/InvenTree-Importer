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

/** The session lock the one running supervisor of an actor holds. */
export function tryLockSupervisor(owner: PoolClient, name: string, seed: number) {
  return owner.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_lock(hashtextextended($1, $2)) AS acquired',
    [name, seed],
  )
}

/** Taken by each fenced write; never waits. */
export function tryLockSupervisorFenceShared(client: PoolClient, name: string, seed: number) {
  return client.query<{ taken: boolean }>(
    'SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1, $2)) AS taken',
    [name, seed],
  )
}

/** A new supervisor's barrier: waits for every fenced write in flight. */
export function lockSupervisorFence(owner: PoolClient, name: string, seed: number) {
  return owner.query('SELECT pg_advisory_xact_lock(hashtextextended($1, $2))', [name, seed])
}
