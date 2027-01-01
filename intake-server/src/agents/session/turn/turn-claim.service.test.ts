import { manualClock, useClock } from '#test/support/clocks.ts'
import { setImmediate } from 'node:timers/promises'
import { assert, describe, expect, test } from 'vitest'
import { waitForClaim } from './turn-claim.service.ts'

describe('turn-claim', () => {
  /** Lets the wait run up to its next timer. */
  const settled = () => setImmediate()

  /** Claims that answer `results` in turn, then find no free slot, with how many were made. */
  function claims(...results: unknown[]) {
    const made = { count: 0 }
    const claim = async () => results[made.count++]
    return { made, claim }
  }

  test('a claim that succeeds at once is returned without waiting', async (t) => {
    useClock(t, manualClock().clock)
    const { made, claim } = claims('cancelled')
    assert.strictEqual(await waitForClaim(claim, new AbortController().signal), 'cancelled')
    assert.strictEqual(made.count, 1)
  })

  test('without a free slot the claim is tried again every half second', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { made, claim } = claims(undefined, undefined, 'claimed')
    const waiting = waitForClaim(claim, new AbortController().signal)
    for (const count of [1, 2]) {
      await settled()
      manual.advance(499)
      await settled()
      assert.strictEqual(made.count, count)
      manual.advance(1)
    }
    assert.strictEqual(await waiting, 'claimed')
    assert.strictEqual(made.count, 3)
  })

  test('the wait gives up as queued after thirty seconds, without another claim', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { made, claim } = claims()
    let outcome: unknown
    const waiting = waitForClaim(claim, new AbortController().signal).then(
      (result) => (outcome = result),
    )
    for (let half = 0; half < 60; half += 1) {
      await settled()
      manual.advance(500)
    }
    await settled()
    // At exactly the limit it tries once more; past it, it does not.
    assert.strictEqual(outcome, undefined)
    assert.strictEqual(made.count, 61)
    manual.advance(500)
    await waiting
    assert.strictEqual(outcome, 'queued')
    assert.strictEqual(made.count, 61)
  })

  test('a shutdown ends the wait as queued at once, without another claim', async (t) => {
    useClock(t, manualClock().clock)
    const shutdown = new AbortController()
    const { made, claim } = claims()
    const waiting = waitForClaim(claim, shutdown.signal)
    await settled()
    shutdown.abort()
    assert.strictEqual(await waiting, 'queued')
    assert.strictEqual(made.count, 1)
  })

  test('a claim that throws reaches the caller with its own error', async (t) => {
    useClock(t, manualClock().clock)
    const error = new Error('agent_supervisor_lock_lost')
    const waiting = waitForClaim(() => Promise.reject(error), new AbortController().signal)
    await expect(waiting).rejects.toBe(error)
  })
})
