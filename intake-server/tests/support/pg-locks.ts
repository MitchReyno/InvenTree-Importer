import assert from 'node:assert/strict'
import { setTimeout } from 'node:timers/promises'

import type { Pool, PoolClient } from 'pg'

/** The PostgreSQL backend that serves this client. */
export async function backendPid(client: PoolClient) {
  const result = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
  return result.rows[0].pid
}

/** Waits until PostgreSQL reports `waiter` blocked by `holder`, and fails after three seconds. */
export async function observeBlocked(pool: Pool, waiter: number, holder: number) {
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    const result = await pool.query<{ blocked: boolean }>(
      'SELECT $2::integer=ANY(pg_blocking_pids($1)) AS blocked',
      [waiter, holder],
    )
    if (result.rows[0].blocked) {
      return
    }
    await setTimeout(10)
  }
  assert.fail('Expected PostgreSQL to report the exact competing backend as blocked')
}

/** Rolls back whatever the client holds and returns it to its pool. */
export async function release(client: PoolClient) {
  await client.query('ROLLBACK').catch(() => undefined)
  client.release()
}
