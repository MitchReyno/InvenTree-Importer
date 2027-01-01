import { assert, describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { RESTART_LOOK_MS, RESTART_RECHECK_MS, restartLooks } from './restart-looks.ts'

describe('restart looks', () => {
  const LOT = 'lot job'
  const SEEN = { head: '7', settings: '1' }

  test('a lot is due when new, then once its batch or the settings change, but not at once', (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const looks = restartLooks()
    assert.isTrue(looks.due(LOT, SEEN))
    looks.record(LOT, SEEN)
    const changes = [
      { ...SEEN, head: '8' },
      { ...SEEN, settings: '2' },
    ]
    time.advance(RESTART_LOOK_MS - 1)
    assert.deepEqual(
      changes.map((now) => looks.due(LOT, now)),
      [false, false],
    )
    time.advance(1)
    assert.deepEqual(
      changes.map((now) => looks.due(LOT, now)),
      [true, true],
    )
    assert.isFalse(looks.due(LOT, SEEN))
  })

  test('an unchanged lot is due after the longer wait, and a forgotten one at once', (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const looks = restartLooks()
    looks.record(LOT, SEEN)
    time.advance(RESTART_RECHECK_MS - 1)
    looks.keep([LOT])
    assert.isFalse(looks.due(LOT, SEEN))
    time.advance(1)
    assert.isTrue(looks.due(LOT, SEEN))
    looks.record(LOT, SEEN)
    looks.keep([])
    assert.isTrue(looks.due(LOT, SEEN))
  })
})
