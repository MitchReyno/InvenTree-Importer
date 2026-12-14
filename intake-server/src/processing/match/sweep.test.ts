import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Pool } from 'pg'
import { deferred } from '@invimport/test-kit'
import { manualClock } from '#test/support/clocks.ts'
import { MATCH_LISTEN_TIMEOUT_MS, subscribeToCommits, UI_EVENT_CHANNEL } from './sweep.ts'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

/**
 * A pool handing out one client whose LISTEN answers only when the test says. Like pg's, a client
 * released with `true` is discarded rather than returned (pg-pool `_release`).
 */
function stalledPool() {
  const client = Object.assign(new EventEmitter(), {
    queries: [] as string[],
    releases: [] as unknown[],
    answer: deferred<void>(),
    query(text: string) {
      client.queries.push(text)
      return client.answer.promise
    },
    release(destroy?: unknown) {
      client.releases.push(destroy)
    },
  })
  const pool = { connect: async () => client } as unknown as Pool
  return { pool, client }
}

const handlers = (signal = new AbortController().signal) => ({
  notified: () => undefined,
  lost: () => undefined,
  signal,
})

// A LISTEN that is never refused leaves its test waiting, so each fails at 5 s instead.
describe('Match sweep commit subscription', { timeout: 5_000 }, () => {
  test('a LISTEN with no answer by its deadline is refused and its connection discarded', async () => {
    const time = manualClock()
    const { pool, client } = stalledPool()
    const outcome = subscribeToCommits(
      pool,
      time.clock,
    )(handlers()).then(
      () => 'listening',
      (error: Error) => error.message,
    )
    await flush()
    assert.deepEqual(client.queries, [`LISTEN ${UI_EVENT_CHANNEL}`])
    time.advance(MATCH_LISTEN_TIMEOUT_MS - 1)
    await flush()
    assert.deepEqual(client.releases, [])
    time.advance(1)
    assert.equal(await outcome, 'match_listen_timeout')
    assert.deepEqual(client.releases, [true])
  })

  test('stopping refuses a pending LISTEN at once and discards its connection', async () => {
    const time = manualClock()
    const { pool, client } = stalledPool()
    const stopping = new AbortController()
    const outcome = subscribeToCommits(
      pool,
      time.clock,
    )(handlers(stopping.signal)).then(
      () => 'listening',
      () => 'refused',
    )
    await flush()
    stopping.abort()
    assert.equal(await outcome, 'refused')
    assert.deepEqual(client.releases, [true])
    assert.equal(time.nextAt(), undefined, 'no deadline timer is left')
  })

  test('an answered LISTEN cancels its deadline, and closing discards the connection', async () => {
    const time = manualClock()
    const { pool, client } = stalledPool()
    const subscribing = subscribeToCommits(pool, time.clock)(handlers())
    await flush()
    client.answer.resolve()
    const subscription = await subscribing
    assert.equal(time.nextAt(), undefined)
    assert.deepEqual(client.releases, [])
    await subscription.close()
    assert.deepEqual(client.releases, [true])
  })
})
