import assert from 'node:assert/strict'
import { describe, it, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { manualClock } from '#test/support/clocks.ts'

import {
  clock,
  every,
  installClock,
  processStartedAt,
  sleep,
  systemClock,
  timeoutSignal,
  type AfterOptions,
  type Clock,
} from './clock.ts'

describe('clock', () => {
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

    it('passes a timer and its options to the installed clock and returns its cancel', (t) => {
      const calls: { ms: number; options: AfterOptions | undefined }[] = []
      let cancelled = 0
      testCleanup(t).after(
        installClock({
          ...fixed(0),
          after: (ms, _fire, options) => {
            calls.push({ ms, options })
            return () => {
              cancelled += 1
            }
          },
        }),
      )

      clock.after(250, () => undefined, { unref: true })()

      assert.deepEqual(calls, [{ ms: 250, options: { unref: true } }])
      assert.equal(cancelled, 1)
    })
  })

  describe('clock timer helpers', () => {
    function fakeClock() {
      const manual = manualClock(0, 0)
      const recorded: { ms: number; unref: boolean }[] = []
      const wrapped: Clock = {
        now: manual.clock.now,
        wallNow: manual.clock.wallNow,
        epochMs: manual.clock.epochMs,
        after(ms, fire, options) {
          recorded.push({ ms, unref: Boolean(options?.unref) })
          return manual.clock.after(ms, fire, options)
        },
      }
      return {
        clock: wrapped,
        recorded,
        pending: () => manual.pendingTimers().length,
        stepNow: manual.stepNow,
        advance: manual.advance,
      }
    }

    it('systemClock.after calls unref only when requested', () => {
      const handles: { unrefCalls: number }[] = []
      vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => {
        const handle = {
          unrefCalls: 0,
          unref() {
            this.unrefCalls += 1
            return this
          },
        }
        handles.push(handle)
        return handle as unknown as ReturnType<typeof setTimeout>
      }) as unknown as typeof setTimeout)
      vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => undefined)

      systemClock.after(10, () => undefined)()
      systemClock.after(10, () => undefined, { unref: false })()
      systemClock.after(10, () => undefined, { unref: true })()

      assert.deepEqual(
        handles.map((handle) => handle.unrefCalls),
        [0, 0, 1],
      )
    })

    it('sleep resolves after ms and forwards unref', async (t) => {
      const fake = fakeClock()
      testCleanup(t).after(installClock(fake.clock))

      let settled = false
      const waiting = sleep(50, { unref: true }).then(() => {
        settled = true
      })

      assert.deepEqual(fake.recorded, [{ ms: 50, unref: true }])
      fake.advance(49)
      await Promise.resolve()
      assert.equal(settled, false)

      fake.advance(1)
      await waiting
      assert.equal(settled, true)
      assert.equal(fake.pending(), 0)
    })

    it('sleep rejects with AbortError, ABORT_ERR and cause on pre-abort and mid-wait abort', async (t) => {
      const fake = fakeClock()
      testCleanup(t).after(installClock(fake.clock))

      const cause = new Error('stop_now')
      const pre = new AbortController()
      pre.abort(cause)
      await assert.rejects(sleep(50, { signal: pre.signal }), (error: unknown) => {
        const err = error as Error & { code?: string; cause?: unknown }
        return err.name === 'AbortError' && err.code === 'ABORT_ERR' && err.cause === cause
      })
      assert.equal(fake.pending(), 0)

      const mid = new AbortController()
      const waiting = sleep(50, { signal: mid.signal })
      assert.equal(fake.pending(), 1)
      mid.abort(cause)
      await assert.rejects(waiting, (error: unknown) => {
        const err = error as Error & { code?: string; cause?: unknown }
        return err.name === 'AbortError' && err.code === 'ABORT_ERR' && err.cause === cause
      })
      assert.equal(fake.pending(), 0)

      // An earlier listener calling stopImmediatePropagation() must not prevent cancellation.
      const blockedController = new AbortController()
      blockedController.signal.addEventListener('abort', (event) => {
        event.stopImmediatePropagation()
      })
      const blockedWait = sleep(1_000, { signal: blockedController.signal })
      const blockedCause = new Error('stopped propagation')
      blockedController.abort(blockedCause)
      await assert.rejects(blockedWait, (error: unknown) => {
        const err = error as Error & { code?: string; cause?: unknown }
        return err.name === 'AbortError' && err.code === 'ABORT_ERR' && err.cause === blockedCause
      })
      assert.equal(fake.pending(), 0)

      // An earlier abort listener advancing the clock past the deadline must still reject, not resolve.
      const advancingController = new AbortController()
      advancingController.signal.addEventListener('abort', () => {
        fake.advance(2_000)
      })
      const advancingWait = sleep(1_000, { signal: advancingController.signal })
      const advancingCause = new Error('aborted before timer fired')
      advancingController.abort(advancingCause)
      await assert.rejects(advancingWait, (error: unknown) => {
        const err = error as Error & { code?: string; cause?: unknown }
        return err.name === 'AbortError' && err.code === 'ABORT_ERR' && err.cause === advancingCause
      })
      assert.equal(fake.pending(), 0)
    })

    it('sleep rejects with AbortError when a synchronous clock aborts and fires inside after()', async (t) => {
      const syncController = new AbortController()
      const syncCause = new Error('aborted during sync after')
      let syncCancelled = 0
      testCleanup(t).after(
        installClock({
          now: () => 0,
          wallNow: () => new Date(0),
          epochMs: () => 0,
          after(_ms, fire) {
            syncController.abort(syncCause)
            fire()
            return () => {
              syncCancelled += 1
            }
          },
        }),
      )
      await assert.rejects(sleep(10, { signal: syncController.signal }), (error: unknown) => {
        const err = error as Error & { code?: string; cause?: unknown }
        return err.name === 'AbortError' && err.code === 'ABORT_ERR' && err.cause === syncCause
      })
      assert.equal(syncCancelled, 1)
    })

    it('every clamps zero intervals, cancels cleanly, and rearms from actual start with ceil rounding', (t) => {
      const fake = fakeClock()
      testCleanup(t).after(installClock(fake.clock))

      // Zero-ms clamp prevents infinite loops in manualClock.advance().
      const zeroTicks: number[] = []
      const stopZero = every(0, () => {
        zeroTicks.push(fake.clock.now())
        if (zeroTicks.length === 3) {
          stopZero()
        }
      })
      fake.advance(5)
      assert.deepEqual(zeroTicks, [1, 2, 3])
      assert.equal(fake.pending(), 0)

      // Delayed tick (stepNow) gets a full period from actual callback start with no burst.
      const base = fake.clock.now()
      const heartbeatTicks: number[] = []
      const stopHeartbeat = every(
        10_000,
        () => {
          heartbeatTicks.push(fake.clock.now())
          // Model 0.1 ms of synchronous callback work: started + 10_000 - now = 9_999.9 -> Math.ceil = 10_000.
          fake.stepNow(0.1)
        },
        { unref: true },
      )
      fake.stepNow(19_999)
      fake.advance(0)
      assert.deepEqual(heartbeatTicks, [base + 19_999])
      const lastRecorded = fake.recorded.at(-1)
      assert.deepEqual(lastRecorded, { ms: 10_000, unref: true })

      fake.advance(9_999)
      assert.deepEqual(heartbeatTicks, [base + 19_999])
      fake.advance(1)
      assert.deepEqual(heartbeatTicks, [base + 19_999, base + 29_999.1])

      stopHeartbeat()
      assert.equal(fake.pending(), 0)
      fake.advance(50_000)
      assert.deepEqual(heartbeatTicks, [base + 19_999, base + 29_999.1])

      // A throwing callback still rearms the interval unless cancelled before throwing.
      let throwingTicks = 0
      const stopThrowing = every(100, () => {
        throwingTicks += 1
        if (throwingTicks === 1) {
          throw new Error('transient tick failure')
        }
      })
      assert.throws(() => fake.advance(100), /transient tick failure/)
      assert.equal(fake.pending(), 1)
      fake.advance(100)
      assert.equal(throwingTicks, 2)
      stopThrowing()
      assert.equal(fake.pending(), 0)
    })

    it('timeoutSignal fires TimeoutError, defaults unref true, and clears timer on cancel or parent abort', (t) => {
      const fake = fakeClock()
      testCleanup(t).after(installClock(fake.clock))

      const timed = timeoutSignal(100)
      assert.deepEqual(fake.recorded.at(-1), { ms: 100, unref: true })
      assert.equal(timed.signal.aborted, false)
      fake.advance(100)
      assert.equal(timed.signal.aborted, true)
      assert.equal((timed.signal.reason as DOMException).name, 'TimeoutError')
      assert.equal(fake.pending(), 0)

      const cancelled = timeoutSignal(100, { unref: false })
      assert.deepEqual(fake.recorded.at(-1), { ms: 100, unref: false })
      cancelled.cancel()
      assert.equal(fake.pending(), 0)
      fake.advance(200)
      assert.equal(cancelled.signal.aborted, false)

      const parent = new AbortController()
      const composed = timeoutSignal(100, { signal: parent.signal })
      assert.equal(fake.pending(), 1)
      parent.abort(new Error('caller_aborted'))
      assert.equal(composed.signal.aborted, true)
      assert.equal((composed.signal.reason as Error).message, 'caller_aborted')
      assert.equal(fake.pending(), 0)

      // An earlier parent listener calling stopImmediatePropagation() must not leave the timer queued.
      const blockedParent = new AbortController()
      blockedParent.signal.addEventListener('abort', (event) => {
        event.stopImmediatePropagation()
      })
      const blockedComposed = timeoutSignal(500, { signal: blockedParent.signal })
      assert.equal(fake.pending(), 1)
      blockedParent.abort(new Error('blocked parent'))
      assert.equal(blockedComposed.signal.aborted, true)
      assert.equal(fake.pending(), 0)

      // Pre-aborted parent schedules no timer and returns a distinct composed signal with the same reason.
      const preAborted = new AbortController()
      const preReason = new Error('already aborted')
      preAborted.abort(preReason)
      const preComposed = timeoutSignal(500, { signal: preAborted.signal })
      assert.equal(fake.pending(), 0)
      assert.notEqual(preComposed.signal, preAborted.signal)
      assert.equal(preComposed.signal.aborted, true)
      assert.equal(preComposed.signal.reason, preReason)
    })

    it('timeoutSignal preserves first abort reason under synchronous fire-then-abort and abort-then-fire', (t) => {
      const fireFirstParent = new AbortController()
      let fireFirstCancelled = 0
      const restoreFireFirst = installClock({
        now: () => 0,
        wallNow: () => new Date(0),
        epochMs: () => 0,
        after(_ms, fire) {
          fire()
          fireFirstParent.abort(new Error('late parent'))
          return () => {
            fireFirstCancelled += 1
          }
        },
      })
      try {
        const result = timeoutSignal(10, { signal: fireFirstParent.signal })
        assert.equal(result.signal.aborted, true)
        assert.equal((result.signal.reason as DOMException).name, 'TimeoutError')
        assert.equal(fireFirstCancelled, 1)
      } finally {
        restoreFireFirst()
      }

      const abortFirstParent = new AbortController()
      const abortReason = new Error('early parent')
      let abortFirstCancelled = 0
      testCleanup(t).after(
        installClock({
          now: () => 0,
          wallNow: () => new Date(0),
          epochMs: () => 0,
          after(_ms, fire) {
            abortFirstParent.abort(abortReason)
            fire()
            return () => {
              abortFirstCancelled += 1
            }
          },
        }),
      )
      const result = timeoutSignal(10, { signal: abortFirstParent.signal })
      assert.equal(result.signal.aborted, true)
      assert.equal(result.signal.reason, abortReason)
      assert.equal(abortFirstCancelled, 1)
    })

    it('every keeps the successor cancel handle when after() fires the first tick inline', (t) => {
      const manual = manualClock(0, 0)
      let firstInline = true
      let ticks = 0
      testCleanup(t).after(
        installClock({
          now: manual.clock.now,
          wallNow: manual.clock.wallNow,
          epochMs: manual.clock.epochMs,
          after(ms, fire, options) {
            if (firstInline) {
              firstInline = false
              fire()
              return () => undefined
            }
            return manual.clock.after(ms, fire, options)
          },
        }),
      )

      const stop = every(100, () => {
        ticks += 1
      })
      assert.equal(ticks, 1)
      assert.equal(manual.pendingTimers().length, 1)

      stop()
      assert.equal(manual.pendingTimers().length, 0)
      manual.advance(500)
      assert.equal(ticks, 1)
    })

    it('every cancels any successor timer if an inline first tick throws before every() returns', (t) => {
      const manual = manualClock(0, 0)
      let firstInline = true
      let ticks = 0
      testCleanup(t).after(
        installClock({
          now: manual.clock.now,
          wallNow: manual.clock.wallNow,
          epochMs: manual.clock.epochMs,
          after(ms, fire, options) {
            if (firstInline) {
              firstInline = false
              fire()
              return () => undefined
            }
            return manual.clock.after(ms, fire, options)
          },
        }),
      )

      assert.throws(
        () =>
          every(100, () => {
            ticks += 1
            throw new Error('inline setup failure')
          }),
        /inline setup failure/,
      )
      assert.equal(ticks, 1)
      assert.equal(manual.pendingTimers().length, 0)
      manual.advance(500)
      assert.equal(ticks, 1)
    })

    it('sleep and timeoutSignal cancel immediately and idempotently when after() aborts without firing', async (t) => {
      const sleepController = new AbortController()
      const sleepReason = new Error('aborted during sleep after')
      let sleepCancels = 0
      const restoreSleep = installClock({
        now: () => 0,
        wallNow: () => new Date(0),
        epochMs: () => 0,
        after() {
          sleepController.abort(sleepReason)
          return () => {
            sleepCancels += 1
          }
        },
      })
      try {
        const wait = sleep(10, { signal: sleepController.signal })
        assert.equal(sleepCancels, 1)
        await assert.rejects(wait, (error: unknown) => {
          const err = error as Error & { code?: string; cause?: unknown }
          return err.name === 'AbortError' && err.code === 'ABORT_ERR' && err.cause === sleepReason
        })
      } finally {
        restoreSleep()
      }

      const timeoutController = new AbortController()
      const timeoutReason = new Error('aborted during timeoutSignal after')
      let timeoutCancels = 0
      testCleanup(t).after(
        installClock({
          now: () => 0,
          wallNow: () => new Date(0),
          epochMs: () => 0,
          after() {
            timeoutController.abort(timeoutReason)
            return () => {
              timeoutCancels += 1
            }
          },
        }),
      )
      const timed = timeoutSignal(10, { signal: timeoutController.signal })
      assert.equal(timeoutCancels, 1)
      assert.equal(timed.signal.aborted, true)
      assert.equal(timed.signal.reason, timeoutReason)
      timed.cancel()
      assert.equal(timeoutCancels, 1)
    })
  })
})
