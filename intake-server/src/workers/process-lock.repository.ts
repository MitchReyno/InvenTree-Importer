import type { PoolClient } from 'pg'

/** A session lock one running process holds; never waits. */
export function tryLockProcess(owner: PoolClient, name: string, seed: number) {
  return owner.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_lock(hashtextextended($1, $2)) AS acquired',
    [name, seed],
  )
}

/** Taken by each fenced write; never waits. */
export function tryLockFenceShared(client: PoolClient, name: string, seed: number) {
  return client.query<{ taken: boolean }>(
    'SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1, $2)) AS taken',
    [name, seed],
  )
}

/** A new process's barrier: waits for every fenced write in flight. */
export function lockFence(owner: PoolClient, name: string, seed: number) {
  return owner.query('SELECT pg_advisory_xact_lock(hashtextextended($1, $2))', [name, seed])
}

/** The connection's own backend PID and start, in microseconds. */
export function selectOwnBackend(owner: PoolClient) {
  return owner.query<{ pid: number; started: string }>(
    `SELECT activity.pid,
            (extract(epoch FROM activity.backend_start) * 1000000)::bigint::text AS started
       FROM pg_stat_activity activity
      WHERE activity.pid = pg_backend_pid()`,
  )
}

/** A lock's holder, read from PostgreSQL's lock table in the caller's transaction. */
export function selectLockHolder(client: PoolClient, name: string, seed: number) {
  // A bigint advisory key shows in `pg_locks` as its high and low 32 bits, with `objsubid` 1.
  return client.query<{ pid: number; started: string | null }>(
    `WITH supervisor AS (SELECT hashtextextended($1, $2) AS key)
     SELECT held.pid,
            (extract(epoch FROM activity.backend_start) * 1000000)::bigint::text AS started
       FROM pg_locks held
       CROSS JOIN supervisor
       LEFT JOIN pg_stat_activity activity ON activity.pid = held.pid
      WHERE held.locktype = 'advisory'
        AND held.granted
        AND held.mode = 'ExclusiveLock'
        AND held.database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND held.classid = ((supervisor.key >> 32) & 4294967295)::oid
        AND held.objid = (supervisor.key & 4294967295)::oid
        AND held.objsubid = 1`,
    [name, seed],
  )
}
