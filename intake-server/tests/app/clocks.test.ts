import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  MANUAL_WALL_START,
  capturedClock,
  fastClock,
  manualClock,
  useClock,
  useSystemClock,
  withClock,
} from '#test/support/clocks.ts'
import { clock } from '#/time/clock.ts'

describe('test clocks', () => {
  it('starts the manual wall readings at the wall start and advances them with the clock', () => {
    const time = manualClock(100, 5_000)

    assert.equal(time.clock.epochMs(), 5_000)
    assert.equal(time.clock.wallNow().getTime(), 5_000)

    time.advance(250)

    assert.equal(time.clock.now(), 350)
    assert.equal(time.clock.epochMs(), 5_250)
    assert.equal(time.clock.wallNow().getTime(), 5_250)
  })

  it('defaults the manual wall start to a fixed date', () => {
    assert.equal(manualClock().clock.epochMs(), MANUAL_WALL_START)
    assert.equal(new Date(MANUAL_WALL_START).toISOString(), '2026-01-01T00:00:00.000Z')
  })

  it('steps the manual wall readings without moving monotonic time or timers', () => {
    const time = manualClock(0, 5_000)
    const fired: number[] = []
    time.clock.after(10, () => fired.push(time.clock.now()))

    time.stepWall(-3_000)

    assert.equal(time.clock.epochMs(), 2_000)
    assert.equal(time.clock.wallNow().getTime(), 2_000)
    assert.equal(time.clock.now(), 0)
    assert.equal(time.nextAt(), 10)
    assert.deepEqual(fired, [])

    time.advance(10)

    assert.deepEqual(fired, [10])
    assert.equal(time.clock.epochMs(), 2_010)
  })

  it('keeps a fraction in manual monotonic time and whole milliseconds in the wall readings', () => {
    const time = manualClock(0, 5_000)

    time.advance(0.5)

    assert.equal(time.clock.now(), 0.5)
    assert.equal(time.clock.epochMs(), 5_000)
    assert.equal(time.clock.wallNow().getTime(), 5_000)

    time.advance(0.75)

    assert.equal(time.clock.now(), 1.25)
    assert.equal(time.clock.epochMs(), 5_001)
    assert.equal(time.clock.wallNow().getTime(), 5_001)
  })

  it('rounds wall readings down just under a millisecond at a present-day epoch', (t) => {
    const time = manualClock()
    time.advance(0.9999)

    assert.equal(time.clock.epochMs(), MANUAL_WALL_START)

    time.stepWall(0.00005)

    assert.equal(time.clock.epochMs(), MANUAL_WALL_START)

    const fractional = manualClock(0, 5_000.5)
    fractional.advance(1)

    assert.equal(fractional.clock.epochMs(), 5_001)
    assert.equal(fractional.clock.wallNow().getTime(), 5_001)

    let real = 1_000
    t.mock.method(performance, 'now', () => real)
    t.mock.method(Date, 'now', () => MANUAL_WALL_START)
    const fast = fastClock(1)
    real += 0.9999

    assert.equal(fast.epochMs(), MANUAL_WALL_START)
    assert.equal(fast.wallNow().getTime(), MANUAL_WALL_START)
  })

  it('runs the fast clock wall readings at its speed, in whole milliseconds', (t) => {
    let real = 1_000
    t.mock.method(performance, 'now', () => real)
    t.mock.method(Date, 'now', () => 50_000)
    const clock = fastClock(10)

    real += 12.375

    assert.equal(clock.now(), 123.75)
    assert.equal(clock.epochMs(), 50_123)
    assert.equal(clock.wallNow().getTime(), 50_123)
  })

  it('captures the date and the epoch reading separately, as the real clock reads them', (t) => {
    t.mock.method(Date, 'now', () => 1_000)
    const clock = capturedClock()

    assert.equal(clock.epochMs(), 1_000)
    assert.notEqual(clock.wallNow().getTime(), 1_000)
  })

  it('keeps a captured clock on the readings that were current when it was made', (t) => {
    const clock = capturedClock()
    t.mock.timers.enable({ apis: ['Date'], now: 1_000 })
    t.mock.method(performance, 'now', () => -1)

    assert.equal(Date.now(), 1_000)
    assert.notEqual(clock.epochMs(), 1_000)
    assert.notEqual(clock.wallNow().getTime(), 1_000)
    assert.ok(clock.now() >= 0)
  })
})

describe('installing a clock in a test', () => {
  it('installs the system clock for the file, and again without complaint', (t) => {
    t.mock.method(Date, 'now', () => 7_000)

    useSystemClock()
    useSystemClock()

    assert.equal(clock.epochMs(), 7_000)
  })

  it('puts the earlier clock back when the test ends', async (t) => {
    useSystemClock()
    const manual = manualClock(0, 5_000)

    await t.test('inside', (inner) => {
      useClock(inner, manual.clock)
      assert.equal(clock.epochMs(), 5_000)
    })

    assert.notEqual(clock.epochMs(), 5_000)
  })

  it('swaps the clock again within one test and unwinds to the first', async (t) => {
    useSystemClock()

    await t.test('inside', (inner) => {
      useClock(inner, manualClock(0, 1_000).clock)
      useClock(inner, manualClock(0, 2_000).clock)
      assert.equal(clock.epochMs(), 2_000)
    })

    assert.ok(clock.epochMs() > 2_000)
  })

  it('puts the earlier clock back after one awaited call', async () => {
    useSystemClock()

    const inside = await withClock(manualClock(0, 3_000).clock, async () => clock.epochMs())

    assert.equal(inside, 3_000)
    assert.ok(clock.epochMs() > 3_000)
  })

  it('does not bring back a clock from a call that has ended', async (t) => {
    useSystemClock()

    await t.test('inside', async (inner) => {
      await withClock(manualClock(0, 4_000).clock, async () => {
        useClock(inner, manualClock(0, 5_000).clock)
        assert.equal(clock.epochMs(), 5_000)
      })
      assert.ok(clock.epochMs() > 5_000)
    })

    assert.ok(clock.epochMs() > 5_000)
  })
})
