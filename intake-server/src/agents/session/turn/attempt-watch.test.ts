import { check, fc } from '@invimport/test-kit/sequence'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { assert, describe, test } from 'vitest'
import { manualClock, withClock } from '#test/support/clocks.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { sleep } from '#/time/clock.ts'
import { watchAttempt } from './attempt-watch.ts'

// The agent sessions spec's limits, stated here so changing the code's fails.
const LASTING_FAILURE_MS = 60_000
const LONGEST_CANCEL_MS = 91_000
const STEP_MS = 500
/** Past the read's limit, so its answer comes during a later poll or between two. */
const LATE_MS = 10_200
const VERY_LATE_MS = 65_000

type Outcome = 'answers' | 'timeout' | 'stalls' | 'refused' | 'late' | 'veryLate' | 'lateRefused'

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
  let reads = 0
  let out = 0
  let mostOut = 0
  let failingSince: number | undefined
  const read = async () => {
    reads += 1
    out += 1
    mostOut = Math.max(mostOut, out)
    const outcome = left.shift() ?? last
    // What the database saw, however late its answer comes.
    const state = time.clock.now() >= cancelAt ? 'cancelled' : 'running'
    if (outcome === 'answers') {
      out -= 1
      failingSince = undefined
      return [{ state }]
    }
    failingSince ??= time.clock.now()
    if (outcome === 'stalls') {
      await new Promise(() => {})
    }
    if (outcome === 'late' || outcome === 'veryLate' || outcome === 'lateRefused') {
      await sleep(outcome === 'veryLate' ? VERY_LATE_MS : LATE_MS)
    }
    out -= 1
    if (outcome === 'late' || outcome === 'veryLate') {
      return [{ state }]
    }
    const code = outcome === 'timeout' ? '57014' : '42501'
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
      await watching
      return {
        at,
        stopped,
        stops,
        reads,
        mostOut,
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

  test('brief failures and a stalled read that recovers leave the turn running', async () => {
    const failed = await watched(['timeout', 'answers', 'timeout'], { forMs: 120_000 })
    assert.isFalse(failed.stopped)
    assert.deepEqual(failed.events, [
      'session_attempt_read_retrying',
      'session_attempt_read_recovered',
      'session_attempt_read_retrying',
      'session_attempt_read_recovered',
    ])

    const stalled = await watched(['late', 'answers', 'veryLate'], { forMs: 60_000 })
    assert.isFalse(stalled.stopped)
    assert.deepEqual(stalled.events, [
      'session_attempt_read_retrying',
      'session_attempt_read_recovered',
      'session_attempt_read_retrying',
    ])
    assert.strictEqual(stalled.mostOut, 1)
  })

  test('an answer from before the cancel that comes late does not put the stop off', async () => {
    const seen = await watched(['veryLate'], { last: 'stalls', cancelAt: STEP_MS + 1 })
    assert.isTrue(seen.stopped)
    assert.isAtMost(seen.at - STEP_MS, LONGEST_CANCEL_MS)
  })

  test('a cancel seen by a read that answers late stops the turn without another read', async () => {
    const seen = await watched(['late'], { last: 'stalls', cancelAt: 0 })
    assert.deepEqual(seen.stops, [undefined])
    assert.strictEqual(seen.reads, 1)
    assert.isAtMost(seen.at, STEP_MS + LATE_MS + STEP_MS)
  })

  test('a lasting error that comes late, between two polls, still stops the turn', async () => {
    const seen = await watched(['lateRefused'])
    assert.strictEqual((seen.stops[0]?.error as { code?: string }).code, '42501')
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
      assert.strictEqual(seen.mostOut, 1, 'one read is out at a time')
      assert.deepEqual(seen.events, ['session_attempt_read_retrying', 'session_attempt_unreadable'])
    })
  }

  test('a turn that ends does not wait for a stalled read', async () => {
    const seen = await watched([], { last: 'stalls', forMs: 2_000 })
    assert.isFalse(seen.stopped)
  })

  const OUTCOME = fc.oneof(
    { weight: 3, arbitrary: fc.constant<Outcome>('answers') },
    { weight: 8, arbitrary: fc.constant<Outcome>('timeout') },
    { weight: 2, arbitrary: fc.constantFrom<Outcome>('late', 'veryLate') },
  )

  test('through any failures, a cancel stops the turn in time and nothing brief does', async () => {
    await check(
      'intake/attempt-watch',
      'default',
      [
        fc.array(OUTCOME, { maxLength: 40 }),
        fc.constantFrom<Outcome>('answers', 'timeout', 'stalls', 'refused', 'lateRefused'),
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
