import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import type { Pool } from 'pg'
import { deferred } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { manualClock } from '#test/support/clocks.ts'
import {
  MATCH_LISTEN_TIMEOUT_MS,
  subscribeToCommits,
  UI_EVENT_CHANNEL,
} from './ui-events-channel.ts'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

/**
 * The shared fake pool, answering LISTEN only when the test says. pg-pool discards a client
 * released with `true` rather than returning it (`_release`); the fake records which. Its
 * clients carry a socket at `connection.stream`, where pg's `Client` keeps it, to count destroys.
 */
function stalledPool(checkout = Promise.resolve()) {
  const answer = deferred<readonly unknown[]>()
  const fake = fakePool([{ match: `LISTEN ${UI_EVENT_CHANNEL}`, reply: () => answer.promise }])
  let destroyed = 0
  const pool = {
    connect: async () => {
      await checkout
      const client = await fake.pool.connect()
      return Object.assign(client, {
        connection: { stream: { destroy: () => (destroyed += 1) } },
      })
    },
  } as unknown as Pool
  return {
    pool,
    answer,
    queries: () => fake.queries.map((query) => query.text),
    releases: () => fake.releases.map((release) => release.discarded),
    destroyed: () => destroyed,
  }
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
    const { pool, queries, releases, destroyed } = stalledPool()
    const outcome = subscribeToCommits(
      pool,
      time.clock,
    )(handlers()).then(
      () => 'listening',
      (error: Error) => error.message,
    )
    await flush()
    assert.deepEqual(queries(), [`LISTEN ${UI_EVENT_CHANNEL}`])
    time.advance(MATCH_LISTEN_TIMEOUT_MS - 1)
    await flush()
    assert.deepEqual(releases(), [])
    time.advance(1)
    assert.strictEqual(await outcome, 'match_listen_timeout')
    assert.deepEqual([releases(), destroyed()], [[true], 1])
  })

  test('stopping refuses a pending LISTEN at once and discards its connection', async () => {
    const time = manualClock()
    const { pool, releases, destroyed } = stalledPool()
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
    assert.strictEqual(await outcome, 'refused')
    assert.deepEqual([releases(), destroyed()], [[true], 1])
    assert.strictEqual(time.nextAt(), undefined, 'no deadline timer is left')
  })

  test('stopping during checkout sends no LISTEN and discards the unused connection', async () => {
    const time = manualClock()
    const checkout = deferred<void>()
    const { pool, queries, releases, destroyed } = stalledPool(checkout.promise)
    const stopping = new AbortController()
    const outcome = subscribeToCommits(
      pool,
      time.clock,
    )(handlers(stopping.signal)).then(
      () => 'listening',
      () => 'refused',
    )
    stopping.abort()
    checkout.resolve()
    assert.strictEqual(await outcome, 'refused')
    assert.deepEqual(queries(), [])
    assert.deepEqual([releases(), destroyed()], [[true], 1])
  })

  test('a LISTEN that fails after it was refused is handled', async () => {
    const time = manualClock()
    const { pool, answer } = stalledPool()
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
    assert.strictEqual(await outcome, 'refused')
    // As pg fails a discarded client's pending query; an unhandled rejection fails the run.
    answer.reject(new Error('Connection terminated'))
    await flush()
  })

  test('an answered LISTEN cancels its deadline, and closing destroys its socket at once', async () => {
    const time = manualClock()
    const { pool, answer, releases, destroyed } = stalledPool()
    const subscribing = subscribeToCommits(pool, time.clock)(handlers())
    await flush()
    answer.resolve([])
    const subscription = await subscribing
    assert.strictEqual(time.nextAt(), undefined)
    assert.deepEqual(releases(), [])
    await subscription.close()
    // Without waiting for the server, so a stalled peer cannot keep the process alive.
    assert.deepEqual([releases(), destroyed()], [[true], 1])
  })
})
