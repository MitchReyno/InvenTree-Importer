import { check, fc } from '@invimport/test-kit/sequence'
import { EventEmitter } from 'node:events'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { Pool, PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { manualClock, useClock, withClock } from '#test/support/clocks.ts'
import { captureLogs, startLogCapture } from '#test/support/logs.ts'
import { sleep } from '#/time/clock.ts'
import { readAttempt, watchAttempt } from './attempt-watch.ts'

// The agent sessions spec's limits, stated here so changing the code's fails.
const LASTING_FAILURE_MS = 60_000
const LONGEST_CANCEL_MS = 91_000
const STEP_MS = 500
/** The longest a read takes: 3 s to connect and 7 s for its answer. */
const LONGEST_READ_MS = 10_000

type Outcome = 'answers' | 'slow' | 'timeout' | 'stalls' | 'refused'

/**
 * Watches an attempt whose reads go as `outcomes` says, then as `last` does, and which is cancelled
 * at `cancelAt`, until the watch stops the turn or `forMs` passes.
 */
async function watched(
  outcomes: readonly Outcome[],
  { last = 'answers', cancelAt = Infinity, forMs = 200_000 } = {} as {
    last?: Outcome
    cancelAt?: number
    forMs?: number
  },
) {
  const time = manualClock()
  const logs = startLogCapture()
  const turn = new AbortController()
  const left = [...outcomes]
  const stops: ({ error: unknown } | undefined)[] = []
  let failingSince: number | undefined
  const read = async () => {
    const outcome = left.shift() ?? last
    // What the database saw, however long its answer takes.
    const state = time.clock.now() >= cancelAt ? 'cancelled' : 'running'
    if (outcome === 'slow' || outcome === 'stalls') {
      await sleep(LONGEST_READ_MS)
    }
    if (outcome === 'answers' || outcome === 'slow') {
      failingSince = undefined
      return [{ state }]
    }
    failingSince ??= time.clock.now()
    const code = { timeout: '57014', stalls: 'ETIMEDOUT', refused: '42501' }[outcome]
    throw Object.assign(new Error('database said no'), { code })
  }
  try {
    return await withClock(time.clock, async () => {
      const watching = watchAttempt('attempt-1', read, turn.signal, (unreadable) => {
        stops.push(unreadable)
        turn.abort()
      })
      while (!turn.signal.aborted && time.clock.now() < forMs) {
        await nextTurn()
        time.advance(STEP_MS)
        await nextTurn()
      }
      const at = time.clock.now()
      const stopped = turn.signal.aborted
      turn.abort()
      // A read still out is waited for.
      time.advance(LONGEST_READ_MS)
      await watching
      return {
        at,
        stopped,
        stops,
        failingFor: at - (failingSince ?? at),
        events: logs.records.map(({ event }) => event),
      }
    })
  } finally {
    logs.stop()
  }
}

describe('attempt-watch', () => {
  test('a cancel stops the turn at the next read', async () => {
    const seen = await watched([], { cancelAt: 1_000 })
    assert.deepEqual(seen.stops, [undefined])
    assert.isAtMost(seen.at, 1_000 + STEP_MS)
  })

  test('brief failures and stalled reads leave the turn running', async () => {
    const failed = await watched(['timeout', 'answers', 'timeout'], { forMs: 120_000 })
    assert.isFalse(failed.stopped)
    assert.deepEqual(failed.events, [
      'session_attempt_read_retrying',
      'session_attempt_read_recovered',
      'session_attempt_read_retrying',
      'session_attempt_read_recovered',
    ])

    const stalled = await watched(['stalls', 'slow', 'stalls'], { forMs: 60_000 })
    assert.isFalse(stalled.stopped)
  })

  test('a read that fails for any other reason stops the turn, and says why', async () => {
    const seen = await watched(['refused'])
    assert.strictEqual(seen.at, STEP_MS)
    assert.strictEqual((seen.stops[0]?.error as { code?: string }).code, '42501')
    assert.deepEqual(seen.events, ['session_attempt_unreadable'])
  })

  for (const last of ['timeout', 'stalls'] as const) {
    test(`a turn whose state can’t be read stops once that lasts: ${last}`, async () => {
      const seen = await watched([], { last })
      assert.isAtLeast(seen.at, LASTING_FAILURE_MS)
      assert.isAtMost(seen.at, LONGEST_CANCEL_MS)
      assert.isDefined(seen.stops[0]?.error)
      assert.deepEqual(seen.events, ['session_attempt_read_retrying', 'session_attempt_unreadable'])
    })
  }

  for (const [name, stalls, before] of [
    ['one stalled connection', 1, 2 * (STEP_MS + LONGEST_READ_MS)],
    ['connections that all stall', Infinity, LONGEST_CANCEL_MS],
  ] as const) {
    test(`a cancel stops the turn through ${name}, each given up in its turn`, async (t) => {
      const time = manualClock()
      useClock(t, time.clock)
      captureLogs(t)
      let opened = 0
      let held = 0
      let mostHeld = 0
      const connect = async () => {
        opened += 1
        held += 1
        mostHeld = Math.max(mostHeld, held)
        const stalled = opened <= stalls
        return Object.assign(new EventEmitter(), {
          query: () =>
            stalled ? new Promise(() => {}) : Promise.resolve({ rows: [['cancelled']] }),
          release: () => {
            held -= 1
          },
        }) as unknown as PoolClient
      }
      const pool = { connect } as unknown as Pool
      const turn = new AbortController()
      const watching = watchAttempt(
        'attempt-1',
        () => readAttempt(pool, 'attempt-1'),
        turn.signal,
        () => turn.abort(),
      )
      while (!turn.signal.aborted && time.clock.now() < 2 * LONGEST_CANCEL_MS) {
        await nextTurn()
        time.advance(STEP_MS)
        await nextTurn()
      }
      assert.isTrue(turn.signal.aborted)
      await watching
      assert.isAtMost(time.clock.now(), before)
      assert.isAbove(opened, 1)
      assert.deepEqual([held, mostHeld], [0, 1])
    })
  }

  const OUTCOME = fc.oneof(
    { weight: 3, arbitrary: fc.constant<Outcome>('answers') },
    { weight: 8, arbitrary: fc.constant<Outcome>('timeout') },
    { weight: 2, arbitrary: fc.constantFrom<Outcome>('slow', 'stalls') },
  )

  test('through any failures, a cancel stops the turn in time and nothing brief does', async () => {
    await check(
      'intake/attempt-watch',
      'default',
      [
        fc.array(OUTCOME, { maxLength: 40 }),
        fc.constantFrom<Outcome>('answers', 'slow', 'timeout', 'stalls', 'refused'),
        fc.nat({ max: 30_000 }),
      ],
      async (outcomes, last, cancelAt) => {
        const seen = await watched(outcomes, { last, cancelAt })
        assert.isTrue(seen.stopped)
        assert.isAtMost(seen.at - cancelAt, LONGEST_CANCEL_MS)
        const [reason] = seen.stops
        if (!reason) {
          assert.isAtLeast(seen.at, cancelAt)
        } else if ((reason.error as { code?: string }).code !== '42501') {
          assert.isAtLeast(seen.failingFor, LASTING_FAILURE_MS)
        }
      },
    )
  })
})
