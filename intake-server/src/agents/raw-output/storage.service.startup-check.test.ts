import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { test, describe } from 'vitest'
import { deferred, testCleanup } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { PoolClient } from 'pg'
import { RAW_OUTPUT_STORE_DEADLINE_MS, rawOutputConnectionAvailable } from './storage.service.ts'
import { rawOutputEvents } from './events.ts'

useSystemClock()

describe('raw-output-startup-check', () => {
  /** A borrowed connection whose queries the test answers, recording how it is given back. */
  function borrowed() {
    const queries: {
      text: string
      answer: (value: unknown) => void
      fail: (error: Error) => void
    }[] = []
    const queryWaiters: (() => void)[] = []
    const released: unknown[] = []
    const releaseWaiters: (() => void)[] = []

    const waitForQuery = (index: number) => {
      if (queries.length > index) {
        return Promise.resolve()
      }
      const ready = deferred<void>()
      queryWaiters[index] = () => ready.resolve()
      return ready.promise
    }

    const waitForRelease = (count: number) => {
      if (released.length >= count) {
        return Promise.resolve()
      }
      const ready = deferred<void>()
      releaseWaiters[count - 1] = () => ready.resolve()
      return ready.promise
    }

    const client = Object.assign(new EventEmitter(), {
      query: (text: string) =>
        new Promise((answer, fail) => {
          const index = queries.length
          queries.push({ text, answer, fail })
          queryWaiters[index]?.()
        }),
      release: (broken?: unknown) => {
        released.push(broken)
        releaseWaiters[released.length - 1]?.()
      },
    })
    const pool = { connect: async () => client as unknown as PoolClient, options: {} }
    return { client, pool, queries, released, waitForQuery, waitForRelease }
  }

  test('a startup check cut at its deadline gives its borrowed connection back healthy once the statement stops', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    testCleanup(t).after(rawOutputEvents.useWriter((_line, done) => done(true)))
    const { pool, queries, released, waitForQuery } = borrowed()
    const checking = rawOutputConnectionAvailable(pool)
    await waitForQuery(0)
    // Past the 2 s deadline the check gives up, but the connection is still its until it recovers.
    manual.advance(RAW_OUTPUT_STORE_DEADLINE_MS)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(released, [])
    // The cancelled statement stops, then the rollback completes.
    queries[0]!.fail(new Error('canceling statement due to user request'))
    await waitForQuery(1)
    assert.equal(queries[1]?.text, 'ROLLBACK')
    queries[1]!.answer({ rows: [] })
    assert.equal(await checking, false)
    // Released healthy: its slot never moved.
    assert.deepEqual(released, [undefined])
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('a borrowed connection whose socket fails is closed, and the check waits for its end', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    testCleanup(t).after(rawOutputEvents.useWriter((_line, done) => done(true)))
    const { client, pool, queries, released, waitForQuery, waitForRelease } = borrowed()
    let done = false
    const checking = rawOutputConnectionAvailable(pool).then((room) => {
      done = true
      return room
    })
    await waitForQuery(0)
    // As pg does, the socket's error also fails the statement in flight.
    client.emit('error', new Error('connection reset'))
    queries[0]!.fail(new Error('connection reset'))
    await waitForRelease(1)
    assert.deepEqual(released, [true])
    assert.equal(done, false)
    client.emit('end')
    assert.equal(await checking, false)
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('a startup check whose answer arrives after its deadline, before the timer runs, finds no room', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    testCleanup(t).after(rawOutputEvents.useWriter((_line, done) => done(true)))
    const room = {
      role_limit: -1,
      role_used: '1',
      database_limit: -1,
      database_used: '1',
      server_spare: '50',
    }
    const client = Object.assign(new EventEmitter(), {
      query: (text: string) => {
        if (text === 'ROLLBACK') {
          return Promise.resolve({ rows: [] })
        }
        // The answer comes only once the deadline has passed, with the timer not yet run.
        manual.stepNow(RAW_OUTPUT_STORE_DEADLINE_MS + 20)
        return Promise.resolve({ rows: [room] })
      },
      release: () => undefined,
    })
    const pool = { connect: async () => client as unknown as PoolClient, options: {} }
    assert.equal(await rawOutputConnectionAvailable(pool), false)
    assert.deepEqual(manual.pendingTimers(), [])
  })
})
