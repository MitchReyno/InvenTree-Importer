import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { systemClock } from './clock.ts'

describe('systemClock', () => {
  it('reads epoch milliseconds through Date.now and leaves the date reading on the real clock', (t) => {
    const before = Date.now()
    t.mock.method(Date, 'now', () => 1_000)

    assert.equal(systemClock.epochMs(), 1_000)
    assert.ok(systemClock.wallNow().getTime() >= before)
  })

  it('reads both wall members from a mocked Date', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 86_400_000 })

    assert.equal(systemClock.epochMs(), 86_400_000)
    assert.equal(systemClock.wallNow().getTime(), 86_400_000)

    t.mock.timers.tick(250)

    assert.equal(systemClock.epochMs(), 86_400_250)
    assert.equal(systemClock.wallNow().toISOString(), '1970-01-02T00:00:00.250Z')
  })

  it('reads monotonic time through performance.now', (t) => {
    t.mock.method(performance, 'now', () => 42.5)

    assert.equal(systemClock.now(), 42.5)
  })
})
