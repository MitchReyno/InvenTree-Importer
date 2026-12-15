import assert from 'node:assert/strict'
import { describe, it, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'

import { clock, installClock, processStartedAt, systemClock, type Clock } from './clock.ts'

describe('processStartedAt', () => {
  it("reads the process's time origin, which a mocked Date does not move", () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 86_400_000 })

    assert.equal(processStartedAt().getTime(), Math.trunc(performance.timeOrigin))
  })
})

describe('systemClock', () => {
  it('reads epoch milliseconds through Date.now and leaves the date reading on the real clock', () => {
    vi.spyOn(Date, 'now').mockImplementation(() => 1_000)

    assert.equal(systemClock.epochMs(), 1_000)
    assert.notEqual(systemClock.wallNow().getTime(), 1_000)
  })

  it('reads both wall members from a mocked Date', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 86_400_000 })

    assert.equal(systemClock.epochMs(), 86_400_000)
    assert.equal(systemClock.wallNow().getTime(), 86_400_000)

    vi.advanceTimersByTime(250)

    assert.equal(systemClock.epochMs(), 86_400_250)
    assert.equal(systemClock.wallNow().toISOString(), '1970-01-02T00:00:00.250Z')
  })

  it('reads monotonic time through performance.now', () => {
    vi.spyOn(performance, 'now').mockImplementation(() => 42.5)

    assert.equal(systemClock.now(), 42.5)
  })
})

describe('the process-wide clock', () => {
  const fixed = (at: number): Clock => ({
    now: () => at,
    wallNow: () => new Date(at),
    epochMs: () => at,
    after: () => () => undefined,
  })

  it('throws on every member until a clock is installed', () => {
    assert.throws(() => clock.now(), /clock_not_installed/)
    assert.throws(() => clock.wallNow(), /clock_not_installed/)
    assert.throws(() => clock.epochMs(), /clock_not_installed/)
    assert.throws(() => clock.after(1, () => undefined), /clock_not_installed/)
  })

  it('refuses a second install and installs again once the first is removed', (t) => {
    const remove = installClock(fixed(1))
    testCleanup(t).after(remove)

    assert.throws(() => installClock(fixed(2)), /clock_already_installed/)

    remove()
    const removeSecond = installClock(fixed(2))
    testCleanup(t).after(removeSecond)

    assert.equal(clock.epochMs(), 2)
  })

  it('reads the installed clock at each call, through a member kept in a variable too', (t) => {
    const { epochMs } = clock
    const removeFirst = installClock(fixed(10))
    assert.equal(epochMs(), 10)
    assert.equal(clock.now(), 10)
    assert.equal(clock.wallNow().getTime(), 10)

    removeFirst()
    testCleanup(t).after(installClock(fixed(20)))

    assert.equal(epochMs(), 20)
  })

  it('leaves the clock in place when a stale remove is called after a later install', (t) => {
    const removeFirst = installClock(fixed(1))
    removeFirst()
    testCleanup(t).after(installClock(fixed(2)))

    removeFirst()

    assert.equal(clock.epochMs(), 2)
  })

  it('leaves the clock in place when a stale remove follows a second install of the same clock', (t) => {
    const same = fixed(3)
    const removeFirst = installClock(same)
    removeFirst()
    testCleanup(t).after(installClock(same))

    removeFirst()

    assert.equal(clock.epochMs(), 3)
  })

  it('passes a timer to the installed clock and returns its cancel', (t) => {
    const calls: number[] = []
    testCleanup(t).after(
      installClock({
        ...fixed(0),
        after: (ms) => {
          calls.push(ms)
          return () => calls.push(-1)
        },
      }),
    )

    clock.after(250, () => undefined)()

    assert.deepEqual(calls, [250, -1])
  })
})
