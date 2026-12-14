import type { TestContext } from 'node:test'
import type { TestScope } from './test-scope.ts'

interface DetailTimer {
  at: number
  run: () => void
  done: boolean
}

/**
 * One controlled clock for tests of a turn's optional detail I/O and the probe's entry wait
 * (`journal.ts`, `settledBy`):
 * `performance.now()`, which every detail deadline reads, stands still until the test moves it,
 * and the timers `settledBy` arms run only when `advance` reaches them. Every other timer, the
 * bridge's and the file system's included, keeps real time, and file bytes and framing stay real,
 * so a detail wait or read ends by its I/O unless the test advances the clock past its deadline.
 *
 * `scope` releases the clock in teardown's first step: every held timer runs, and any armed
 * after that keeps real time, so a wait the test never advanced cannot outlive it.
 */
export function detailClock(
  t: TestContext,
  scope: Pick<TestScope, 'onRelease'>,
  {
    start = 1_000_000,
    trailerTimers = false,
  }: {
    start?: number
    /**
     * Also holds the raw-output trailer's timers to the clock: the guest's `RawOutputSink.take`,
     * the coordinator's `awaitTrailer` and its source's cutoff expiry (`trailerSource`), so real
     * frames decide a trailer's fate, not a live timer racing a loaded runner.
     */
    trailerTimers?: boolean
  } = {},
) {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const timers = new Set<DetailTimer>()
  const delays: number[] = []
  const waiters: { count: number; resolve: () => void }[] = []
  let step = 0
  let released = false

  const clock = {
    now: start,
    /** The delay of each detail timer armed, in order. */
    delays,
    /** The delay of each probe entry wait's timer (`awaitRecordedEnd`), kept apart from `delays`. */
    entryWaits: [] as number[],
    /**
     * Each trailer timer armed, with `trailerTimers`, by origin: the coordinator's `awaitTrailer`,
     * the guest's `RawOutputSink.take` (called from `serveGuestTurn`), or any other `take`.
     */
    trailerTimers: [] as {
      origin: 'awaitTrailer' | 'trailerSource' | 'guest take' | 'other take'
      ms: number
    }[],
    /** Resolves once `count` detail timers have been armed in all. */
    // TODO(#718): unbounded, and not raced against the code settling without arming a timer.
    armed(count = 1) {
      return new Promise<void>((resolve) => {
        if (delays.length >= count) {
          resolve()
        } else {
          waiters.push({ count, resolve })
        }
      })
    },
    /** Moves the clock on by `ms`, running each detail timer that falls due. */
    advance(ms: number) {
      clock.now += ms
      for (const timer of [...timers]) {
        if (!timer.done && timer.at <= clock.now) {
          timer.done = true
          timers.delete(timer)
          timer.run()
        }
      }
    },
    /** Moves the clock on by `ms` just after its next reading, as a pause there would. */
    stepAfterNextRead(ms: number) {
      step = ms
    },
  }

  scope.onRelease(() => {
    released = true
    for (const timer of [...timers]) {
      timer.done = true
      timers.delete(timer)
      timer.run()
    }
  })

  t.mock.method(performance, 'now', () => {
    const value = clock.now
    clock.now += step
    step = 0
    return value
  })
  t.mock.method(globalThis, 'setTimeout', ((
    callback: (...args: unknown[]) => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (released) {
      return realSetTimeout(callback, ms, ...rest)
    }
    const stack = new Error().stack ?? ''
    const trailer =
      trailerTimers &&
      ['awaitTrailer', 'trailerSource', 'RawOutputSink.take'].some((name) => stack.includes(name))
    if (trailer) {
      const timer: DetailTimer = {
        at: clock.now + (ms ?? 0),
        run: () => callback(...rest),
        done: false,
      }
      timers.add(timer)
      const origin = stack.includes('awaitTrailer')
        ? 'awaitTrailer'
        : stack.includes('trailerSource')
          ? 'trailerSource'
          : stack.includes('serveGuestTurn')
            ? 'guest take'
            : 'other take'
      clock.trailerTimers.push({ origin, ms: ms ?? 0 })
      return heldTimer(timer)
    }
    if (!stack.includes('settledBy')) {
      return realSetTimeout(callback, ms, ...rest)
    }
    const timer: DetailTimer = {
      at: clock.now + (ms ?? 0),
      run: () => callback(...rest),
      done: false,
    }
    timers.add(timer)
    if (stack.includes('awaitRecordedEnd') && !stack.includes('endWithDetail')) {
      clock.entryWaits.push(ms ?? 0)
      return heldTimer(timer)
    }
    delays.push(ms ?? 0)
    for (const waiter of waiters.filter(({ count }) => delays.length >= count)) {
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve()
    }
    return heldTimer(timer)
  }) as typeof setTimeout)
  t.mock.method(globalThis, 'clearTimeout', ((handle?: unknown) => {
    if (timers.has(handle as DetailTimer)) {
      ;(handle as DetailTimer).done = true
      timers.delete(handle as DetailTimer)
      return
    }
    realClearTimeout(handle as Parameters<typeof clearTimeout>[0])
  }) as typeof clearTimeout)
  return clock
}

/** A held timer as callers use one: `unref` and `ref` are no-ops, since it never keeps a process up. */
function heldTimer(timer: DetailTimer) {
  const handle = Object.assign(timer, {
    unref: () => handle,
    ref: () => handle,
    hasRef: () => false,
  })
  return handle as unknown as ReturnType<typeof setTimeout>
}

/** Lets pending file and socket I/O and the callbacks after it run, without moving the clock. */
export async function ioSettled() {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}
