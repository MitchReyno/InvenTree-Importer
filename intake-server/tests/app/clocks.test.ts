import { cleanupScope, testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert } from '@invimport/test-kit/assert'
import { expect, beforeAll, describe, it, vi } from 'vitest'

import {
  MANUAL_WALL_START,
  capturedClock,
  fastClock,
  manualClock,
  useClock,
  useFastClock,
  useSystemClock,
  withClock,
} from '#test/support/clocks.ts'
import { clock } from '#/time/clock.ts'

describe('test clocks', () => {
  it('starts the manual wall readings at the wall start and advances them with the clock', () => {
    const time = manualClock(100, 5_000)

    assert.strictEqual(time.clock.epochMs(), 5_000)
    assert.strictEqual(time.clock.wallNow().getTime(), 5_000)

    time.advance(250)

    assert.strictEqual(time.clock.now(), 350)
    assert.strictEqual(time.clock.epochMs(), 5_250)
    assert.strictEqual(time.clock.wallNow().getTime(), 5_250)
  })

  it('defaults the manual wall start to a fixed date', () => {
    assert.strictEqual(manualClock().clock.epochMs(), MANUAL_WALL_START)
    assert.strictEqual(new Date(MANUAL_WALL_START).toISOString(), '2026-01-01T00:00:00.000Z')
  })

  it('steps the manual wall readings without moving monotonic time or timers', () => {
    const time = manualClock(0, 5_000)
    const fired: number[] = []
    time.clock.after(10, () => fired.push(time.clock.now()))

    time.stepWall(-3_000)

    assert.strictEqual(time.clock.epochMs(), 2_000)
    assert.strictEqual(time.clock.wallNow().getTime(), 2_000)
    assert.strictEqual(time.clock.now(), 0)
    assert.strictEqual(time.nextAt(), 10)
    assert.deepEqual(fired, [])

    time.advance(10)

    assert.deepEqual(fired, [10])
    assert.strictEqual(time.clock.epochMs(), 2_010)
  })

  it('keeps a fraction in manual monotonic time and whole milliseconds in the wall readings', () => {
    const time = manualClock(0, 5_000)

    time.advance(0.5)

    assert.strictEqual(time.clock.now(), 0.5)
    assert.strictEqual(time.clock.epochMs(), 5_000)
    assert.strictEqual(time.clock.wallNow().getTime(), 5_000)

    time.advance(0.75)

    assert.strictEqual(time.clock.now(), 1.25)
    assert.strictEqual(time.clock.epochMs(), 5_001)
    assert.strictEqual(time.clock.wallNow().getTime(), 5_001)
  })

  it('rounds wall readings down just under a millisecond at a present-day epoch', () => {
    const time = manualClock()
    time.advance(0.9999)

    assert.strictEqual(time.clock.epochMs(), MANUAL_WALL_START)

    time.stepWall(0.00005)

    assert.strictEqual(time.clock.epochMs(), MANUAL_WALL_START)

    const fractional = manualClock(0, 5_000.5)
    fractional.advance(1)

    assert.strictEqual(fractional.clock.epochMs(), 5_001)
    assert.strictEqual(fractional.clock.wallNow().getTime(), 5_001)

    let real = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => real)
    vi.spyOn(Date, 'now').mockImplementation(() => MANUAL_WALL_START)
    const fast = fastClock(1)
    real += 0.9999

    assert.strictEqual(fast.epochMs(), MANUAL_WALL_START)
    assert.strictEqual(fast.wallNow().getTime(), MANUAL_WALL_START)
  })

  it('runs the fast clock wall readings at its speed, in whole milliseconds, unless scaleWall is false', () => {
    let real = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => real)
    let wall = 50_000
    vi.spyOn(Date, 'now').mockImplementation(() => wall)
    const scaled = fastClock(10)
    const unscaledWall = fastClock(10, Number.POSITIVE_INFINITY, { scaleWall: false })

    real += 12.375
    wall += 12

    assert.strictEqual(scaled.now(), 123.75)
    assert.strictEqual(scaled.epochMs(), 50_123)
    assert.strictEqual(scaled.wallNow().getTime(), 50_123)

    assert.strictEqual(unscaledWall.now(), 123.75)
    assert.strictEqual(unscaledWall.epochMs(), 50_012)
  })

  it('stepNow advances manual readings without firing timers and advance drains overdue timers monotonically', () => {
    const time = manualClock(0, 5_000)
    const log: string[] = []
    time.clock.after(10, () => {
      log.push(`first@${time.clock.now()}`)
      time.clock.after(5, () => {
        log.push(`nested@${time.clock.now()}`)
        time.stepNow(20)
      })
    })
    time.clock.after(
      15,
      () => {
        log.push(`second@${time.clock.now()}`)
      },
      { unref: true },
    )
    assert.deepEqual(time.pendingTimers(), [
      { at: 10, unref: false },
      { at: 15, unref: true },
    ])

    time.stepNow(25)
    assert.strictEqual(time.clock.now(), 25)
    assert.strictEqual(time.clock.epochMs(), 5_025)
    assert.deepEqual(log, [])

    time.advance(10)
    // Both overdue timers fire at current now (25), nested fires at 30 and steps to 50,
    // and advance does not rewind now back to 35.
    assert.deepEqual(log, ['first@25', 'second@25', 'nested@30'])
    assert.strictEqual(time.clock.now(), 50)
    assert.strictEqual(time.clock.epochMs(), 5_050)

    // stepNow is monotonic and refuses negative or non-finite deltas.
    assert.throws(() => time.stepNow(-1), RangeError)
    assert.throws(() => time.stepNow(Number.NaN), RangeError)
    assert.throws(() => time.stepNow(Number.POSITIVE_INFINITY), RangeError)
    assert.strictEqual(time.clock.now(), 50)
  })

  it('useFastClock installs a fast clock on the process-wide clock', (t) => {
    let real = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => real)
    let wall = 50_000
    vi.spyOn(Date, 'now').mockImplementation(() => wall)

    useFastClock(10, { scaleWall: false })
    testCleanup(t).after(() => useSystemClock())

    real += 5
    wall += 5
    assert.strictEqual(clock.now(), 50)
    assert.strictEqual(clock.epochMs(), 50_005)
  })

  it('captures the date and the epoch reading separately, as the real clock reads them', () => {
    vi.spyOn(Date, 'now').mockImplementation(() => 1_000)
    const clock = capturedClock()

    assert.strictEqual(clock.epochMs(), 1_000)
    assert.notStrictEqual(clock.wallNow().getTime(), 1_000)
  })

  it('keeps a captured clock on the readings that were current when it was made', () => {
    const clock = capturedClock()
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 })
    vi.spyOn(performance, 'now').mockImplementation(() => -1)

    assert.strictEqual(Date.now(), 1_000)
    assert.notStrictEqual(clock.epochMs(), 1_000)
    assert.notStrictEqual(clock.wallNow().getTime(), 1_000)
    assert.ok(clock.now() >= 0)
  })
})

describe('installing a clock in a test', () => {
  it('installs the system clock for the file, and again without complaint', () => {
    vi.spyOn(Date, 'now').mockImplementation(() => 7_000)

    useSystemClock()
    useSystemClock()

    assert.strictEqual(clock.epochMs(), 7_000)
  })

  // What a test's end puts back is read by the last cleanup the case registers. Cleanup runs in
  // the order it was registered, so that one runs after the helpers' own.
  it('puts the earlier clock back when the test ends', (t) => {
    useSystemClock()
    useClock(t, manualClock(0, 5_000).clock)
    assert.strictEqual(clock.epochMs(), 5_000)

    testCleanup(t).after(() => {
      assert.notStrictEqual(clock.epochMs(), 5_000)
    })
  })

  it('swaps the clock again within one test and unwinds to the first', (t) => {
    useSystemClock()
    useClock(t, manualClock(0, 1_000).clock)
    useClock(t, manualClock(0, 2_000).clock)
    assert.strictEqual(clock.epochMs(), 2_000)

    testCleanup(t).after(() => {
      assert.ok(clock.epochMs() > 2_000)
    })
  })

  it('puts the earlier clock back after one awaited call', async () => {
    useSystemClock()

    const inside = await withClock(manualClock(0, 3_000).clock, async () => clock.epochMs())

    assert.strictEqual(inside, 3_000)
    assert.ok(clock.epochMs() > 3_000)
  })

  it('does not bring back a clock from a call that has ended', async (t) => {
    useSystemClock()
    await withClock(manualClock(0, 4_000).clock, async () => {
      useClock(t, manualClock(0, 5_000).clock)
      assert.strictEqual(clock.epochMs(), 5_000)
    })
    assert.ok(clock.epochMs() > 5_000)

    testCleanup(t).after(() => {
      assert.ok(clock.epochMs() > 5_000)
    })
  })

  it('restores after a second swap that follows an ended call', async (t) => {
    useSystemClock()
    await withClock(manualClock(0, 4_000).clock, async () => {
      useClock(t, manualClock(0, 5_000).clock)
    })
    useClock(t, manualClock(0, 6_000).clock)
    assert.strictEqual(clock.epochMs(), 6_000)

    testCleanup(t).after(() => {
      assert.ok(clock.epochMs() > 6_000)
    })
  })

  // The rule every nesting of the helpers follows: when a stretch ends, the clock from before it is
  // back, and the stretches started inside it have ended with it. Each seed is a real test, whose
  // end its own last cleanup checks; a stretch nested inside it is a cleanup scope, which ends as
  // a test does.
  describe('keeps to the nesting rule over random sequences of the helpers', () => {
    const BASE = 0
    // Each fake clock reads its own number; the real clock reads far above them all.
    const current = () => (clock.epochMs() < 1_000_000 ? clock.epochMs() : BASE)

    interface Stretch {
      before: number
    }

    beforeAll(() => {
      useSystemClock()
    })

    for (let seed = 1; seed <= 200; seed += 1) {
      it(`seed ${seed}`, async (t) => {
        let state = seed
        const random = (below: number) => {
          state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
          return Math.floor(state / 65_536) % below
        }
        let made = 0
        const fresh = () => {
          made += 1
          return { id: made, clock: manualClock(0, made).clock }
        }
        const log: string[] = []
        const stack: Stretch[] = []
        const ofOwner = new Map<TestHooks, Stretch>()
        let expected = BASE
        const check = (step: string) => {
          log.push(`${step}=${expected}`)
          assert.strictEqual(current(), expected, `seed ${seed}: ${log.join(' ')}`)
        }
        const end = (stretch: Stretch | undefined) => {
          const at = stretch ? stack.indexOf(stretch) : -1
          if (stretch && at !== -1) {
            stack.length = at
            expected = stretch.before
          }
        }

        const run = async (owner: TestHooks, depth: number): Promise<void> => {
          for (let steps = 1 + random(4); steps > 0; steps -= 1) {
            const choice = depth >= 3 ? 0 : random(3)
            if (choice === 0) {
              const next = fresh()
              const mine = ofOwner.get(owner)
              if (!mine || !stack.includes(mine)) {
                const stretch = { before: expected }
                stack.push(stretch)
                ofOwner.set(owner, stretch)
              }
              useClock(owner, next.clock)
              expected = next.id
              check('use')
            } else if (choice === 1) {
              const next = fresh()
              const stretch = { before: expected }
              stack.push(stretch)
              const fails = random(4) === 0
              const work = withClock(next.clock, async () => {
                expected = next.id
                check('with')
                await run(owner, depth + 1)
                if (fails) {
                  throw new Error('work failed')
                }
              })
              await (fails ? expect(work).rejects.toThrow(/work failed/) : work)
              end(stretch)
              check(fails ? 'failWith' : 'endWith')
            } else {
              let sub: TestHooks | undefined
              await cleanupScope(async (inner) => {
                sub = inner
                await run(inner, depth + 1)
              })
              end(sub && ofOwner.get(sub))
              check('endSub')
            }
          }
        }

        await run(t, 0)
        testCleanup(t).after(() => {
          end(ofOwner.get(t))
          check('endTest')
          assert.strictEqual(expected, BASE)
        })
      })
    }
  })
})
