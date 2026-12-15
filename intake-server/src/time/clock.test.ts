import assert from 'node:assert/strict'
import { describe, it, vi } from 'vitest'

import { systemClock } from './clock.ts'

describe('systemClock', () => {
  it('reads epoch milliseconds through Date.now and leaves the date reading on the real clock', (t) => {
    vi.spyOn(Date, 'now').mockImplementation(() => 1_000)

    assert.equal(systemClock.epochMs(), 1_000)
    assert.notEqual(systemClock.wallNow().getTime(), 1_000)
  })

  it('reads both wall members from a mocked Date', (t) => {
    vi.useFakeTimers({ toFake: ['Date'], now: 86_400_000 })

    assert.equal(systemClock.epochMs(), 86_400_000)
    assert.equal(systemClock.wallNow().getTime(), 86_400_000)

    vi.advanceTimersByTime(250)

    assert.equal(systemClock.epochMs(), 86_400_250)
    assert.equal(systemClock.wallNow().toISOString(), '1970-01-02T00:00:00.250Z')
  })

  it('reads monotonic time through performance.now', (t) => {
    vi.spyOn(performance, 'now').mockImplementation(() => 42.5)

    assert.equal(systemClock.now(), 42.5)
  })
})
