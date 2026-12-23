import { assert, test, describe } from 'vitest'
import { setImmediate as turn } from 'node:timers/promises'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { hostReleases } from './host-releases.ts'
import { RELEASE_HOLD_MS } from './release-hold.ts'

describe('host-releases', () => {
  /** Releases that settle only when told, by view. */
  function steered() {
    const settle = new Map<string, { resolve: () => void; reject: (error: Error) => void }>()
    const releases = hostReleases(
      (_attempt, view) =>
        new Promise<void>((resolve, reject) => {
          settle.set(view, { resolve, reject })
        }),
    )
    const holding = (attempt: string) => {
      const state = { over: false }
      void releases.hold(attempt).then(() => {
        state.over = true
      })
      return state
    }
    return { releases, settle, holding }
  }

  test('a hold waits for every release under way when it is checked, and for no later one', async (t) => {
    useClock(t, manualClock().clock)
    const { releases, settle, holding } = steered()
    releases.release('a', '1')
    releases.release('a', '2')
    const hold = holding('a')
    releases.release('a', '3')
    settle.get('1')!.resolve()
    await turn()
    assert.strictEqual(hold.over, false)
    // A release that failed is settled too: only the database says whether it took effect.
    settle.get('2')!.reject(new Error('connection_lost'))
    await turn()
    assert.strictEqual(hold.over, true)
    const next = holding('a')
    await turn()
    assert.strictEqual(next.over, false)
  })

  test('several slow releases share one bound', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { releases, holding } = steered()
    releases.release('a', '1')
    releases.release('a', '2')
    const hold = holding('a')
    manual.advance(RELEASE_HOLD_MS - 1)
    await turn()
    assert.strictEqual(hold.over, false)
    manual.advance(1)
    await turn()
    assert.strictEqual(hold.over, true)
  })

  test('an attempt with nothing under way is not held, whatever another attempt waits for', async (t) => {
    useClock(t, manualClock().clock)
    const { releases, settle, holding } = steered()
    releases.release('a', '1')
    const other = holding('b')
    await turn()
    assert.strictEqual(other.over, true)
    settle.get('1')!.resolve()
    await turn()
    const done = holding('a')
    await turn()
    assert.strictEqual(done.over, true)
  })
})
