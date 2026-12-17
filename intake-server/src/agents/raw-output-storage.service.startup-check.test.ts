import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { EventEmitter } from 'node:events'
import type { PoolClient } from 'pg'
import { rawOutputConnectionAvailable } from '#/agents/raw-output-storage.service.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'

useSystemClock()

describe('raw-output-startup-check', () => {
  /** A borrowed connection whose queries the test answers, recording how it is given back. */
  function borrowed() {
    const queries: {
      text: string
      answer: (value: unknown) => void
      fail: (error: Error) => void
    }[] = []
    const released: unknown[] = []
    const client = Object.assign(new EventEmitter(), {
      query: (text: string) =>
        new Promise((answer, fail) => {
          queries.push({ text, answer, fail })
        }),
      release: (broken?: unknown) => {
        released.push(broken)
      },
    })
    const pool = { connect: async () => client as unknown as PoolClient, options: {} }
    return { client, pool, queries, released }
  }

  test('a startup check cut at its deadline gives its borrowed connection back healthy once the statement stops', async (t) => {
    testCleanup(t).after(rawOutputEvents.useWriter((_line, done) => done(true)))
    const { pool, queries, released } = borrowed()
    const checking = rawOutputConnectionAvailable(pool)
    // Past the 2 s deadline the check gives up, but the connection is still its until it recovers.
    await new Promise((resolve) => setTimeout(resolve, 2300))
    assert.deepEqual(released, [])
    // The cancelled statement stops, then the rollback completes.
    queries[0]!.fail(new Error('canceling statement due to user request'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.strictEqual(queries[1]?.text, 'ROLLBACK')
    queries[1]!.answer({ rows: [] })
    assert.strictEqual(await checking, false)
    // Released healthy: its slot never moved.
    assert.deepEqual(released, [undefined])
  })

  test('a borrowed connection whose socket fails is closed, and the check waits for its end', async (t) => {
    testCleanup(t).after(rawOutputEvents.useWriter((_line, done) => done(true)))
    const { client, pool, queries, released } = borrowed()
    let done = false
    const checking = rawOutputConnectionAvailable(pool).then((room) => {
      done = true
      return room
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    // As pg does, the socket's error also fails the statement in flight.
    client.emit('error', new Error('connection reset'))
    queries[0]!.fail(new Error('connection reset'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(released, [true])
    assert.strictEqual(done, false)
    client.emit('end')
    assert.strictEqual(await checking, false)
  })

  test('a startup check whose answer arrives after its deadline, before the timer runs, finds no room', async (t) => {
    testCleanup(t).after(rawOutputEvents.useWriter((_line, done) => done(true)))
    const deadline = performance.now() + 2000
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
        while (performance.now() < deadline + 20) {
          /* busy: an event-loop stall */
        }
        return Promise.resolve({ rows: [room] })
      },
      release: () => undefined,
    })
    const pool = { connect: async () => client as unknown as PoolClient, options: {} }
    assert.strictEqual(await rawOutputConnectionAvailable(pool), false)
  })
})
