import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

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

describe('processStartedAt', () => {
  it("reads the process's time origin, which a mocked Date does not move", (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 86_400_000 })

    assert.equal(processStartedAt().getTime(), Math.trunc(performance.timeOrigin))
  })
})

describe('systemClock', () => {
  it('reads epoch milliseconds through Date.now and leaves the date reading on the real clock', (t) => {
    t.mock.method(Date, 'now', () => 1_000)

    assert.equal(systemClock.epochMs(), 1_000)
    assert.notEqual(systemClock.wallNow().getTime(), 1_000)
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
    t.after(remove)

    assert.throws(() => installClock(fixed(2)), /clock_already_installed/)

    remove()
    const removeSecond = installClock(fixed(2))
    t.after(removeSecond)

    assert.equal(clock.epochMs(), 2)
  })

  it('reads the installed clock at each call, through a member kept in a variable too', (t) => {
    const { epochMs } = clock
    const removeFirst = installClock(fixed(10))
    assert.equal(epochMs(), 10)
    assert.equal(clock.now(), 10)
    assert.equal(clock.wallNow().getTime(), 10)

    removeFirst()
    t.after(installClock(fixed(20)))

    assert.equal(epochMs(), 20)
  })

  it('leaves the clock in place when a stale remove is called after a later install', (t) => {
    const removeFirst = installClock(fixed(1))
    removeFirst()
    t.after(installClock(fixed(2)))

    removeFirst()

    assert.equal(clock.epochMs(), 2)
  })

  it('leaves the clock in place when a stale remove follows a second install of the same clock', (t) => {
    const same = fixed(3)
    const removeFirst = installClock(same)
    removeFirst()
    t.after(installClock(same))

    removeFirst()

    assert.equal(clock.epochMs(), 3)
  })

  it('passes a timer and its options to the installed clock and returns its cancel', (t) => {
    const calls: { ms: number; options: AfterOptions | undefined }[] = []
    let cancelled = 0
    t.after(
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
    let now = 0
    let seq = 0
    const timers = new Map<
      number,
      { at: number; fire: () => void; unref: boolean; delay: number }
    >()
    const recorded: { ms: number; unref: boolean }[] = []

    const nextDue = (until: number) => {
      let found:
        [number, { at: number; fire: () => void; unref: boolean; delay: number }] | undefined
      for (const entry of timers) {
        if (entry[1].at <= until && (!found || entry[1].at < found[1].at)) {
          found = entry
        }
      }
      return found
    }

    const fake: Clock = {
      now: () => now,
      wallNow: () => new Date(now),
      epochMs: () => Math.floor(now),
      after(ms, fire, options) {
        seq += 1
        const id = seq
        const unref = Boolean(options?.unref)
        recorded.push({ ms, unref })
        timers.set(id, { at: now + Math.max(0, ms), fire, unref, delay: ms })
        return () => {
          timers.delete(id)
        }
      },
    }

    return {
      clock: fake,
      recorded,
      pending: () => timers.size,
      stepNow(ms: number) {
        now += ms
      },
      advance(ms: number) {
        const until = now + ms
        for (let due = nextDue(until); due; due = nextDue(until)) {
          timers.delete(due[0])
          now = Math.max(now, due[1].at)
          due[1].fire()
        }
        now = Math.max(now, until)
      },
    }
  }

  it('systemClock.after calls unref only when requested', (t) => {
    const handles: { unrefCalls: number }[] = []
    t.mock.method(globalThis, 'setTimeout', () => {
      const handle = {
        unrefCalls: 0,
        unref() {
          this.unrefCalls += 1
          return this
        },
      }
      handles.push(handle)
      return handle as unknown as ReturnType<typeof setTimeout>
    })
    t.mock.method(globalThis, 'clearTimeout', () => undefined)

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
    t.after(installClock(fake.clock))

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
    t.after(installClock(fake.clock))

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
  })

  it('every clamps zero intervals, cancels cleanly, and rearms from actual start with ceil rounding', (t) => {
    const fake = fakeClock()
    t.after(installClock(fake.clock))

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
  })

  it('timeoutSignal fires TimeoutError, defaults unref true, and clears timer on cancel or parent abort', (t) => {
    const fake = fakeClock()
    t.after(installClock(fake.clock))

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
  })
})
