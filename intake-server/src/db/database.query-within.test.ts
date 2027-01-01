import { EventEmitter } from 'node:events'
import type { Pool, PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { isBriefDatabaseFailure } from './brief-failures.ts'
import { queryWithin } from './database.ts'

const LIMIT_MS = 1_000

/** A pool of one connection, and how it was given back. */
function onePool() {
  const given: string[] = []
  const client = Object.assign(new EventEmitter(), {
    release: (broken?: boolean) => given.push(broken ? 'closed' : 'released'),
    connection: { stream: { destroy: () => given.push('destroyed') } },
  })
  const pool = { connect: async () => client as unknown as PoolClient } as unknown as Pool
  return { client, given, pool }
}

describe('database queryWithin', () => {
  test('an answer in time gives the connection back', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const { client, given, pool } = onePool()
    assert.strictEqual(await queryWithin(pool, LIMIT_MS, async () => 'answer'), 'answer')
    time.advance(LIMIT_MS)
    assert.deepEqual(given, ['released'])
    assert.strictEqual(client.listenerCount('error'), 0)
  })

  test('a query that never answers fails briefly at its limit and holds no connection', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const { client, given, pool } = onePool()
    const failure = queryWithin(pool, LIMIT_MS, () => new Promise(() => {})).catch(
      (error: unknown) => error,
    )
    await Promise.resolve()
    time.advance(LIMIT_MS - 1)
    assert.deepEqual(given, [])
    time.advance(1)
    assert.isTrue(isBriefDatabaseFailure(await failure))
    assert.deepEqual(given, ['closed', 'destroyed'])
    // The destroyed socket may still report itself.
    client.emit('error', new Error('Connection terminated'))
  })

  test('a query that fails keeps its own error and closes the connection', async (t) => {
    useClock(t, manualClock().clock)
    const { given, pool } = onePool()
    const denied = Object.assign(new Error('permission denied'), { code: '42501' })
    await expect(queryWithin(pool, LIMIT_MS, () => Promise.reject(denied))).rejects.toBe(denied)
    assert.include(given, 'closed')
  })
})
