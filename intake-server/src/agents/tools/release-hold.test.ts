import { assert, test, describe } from 'vitest'
import { setImmediate as turn } from 'node:timers/promises'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { holdForReleases, RELEASE_HOLD_MS } from './release-hold.ts'

describe('release-hold', () => {
  test('ends as soon as the releases settle, leaving no timer behind', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    await holdForReleases(Promise.resolve())
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('ends at the bound when they do not, without keeping the process alive', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    let over = false
    const hold = holdForReleases(new Promise(() => {})).then(() => {
      over = true
    })
    assert.deepEqual(manual.pendingTimers(), [{ at: RELEASE_HOLD_MS, unref: true }])
    manual.advance(RELEASE_HOLD_MS - 1)
    await turn()
    assert.strictEqual(over, false)
    manual.advance(1)
    await hold
  })
})
