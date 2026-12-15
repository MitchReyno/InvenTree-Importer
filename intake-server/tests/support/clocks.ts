import type { TestContext } from 'node:test'
import { installClock, systemClock, type Clock } from '../../src/time/clock.ts'

/** Where a manual clock's wall readings start unless the test says: 2026-01-01T00:00:00Z. */
export const MANUAL_WALL_START = 1_767_225_600_000

/**
 * A clock that moves only when the test advances it, firing due timers in time order. Its wall
 * readings start at `wallStart` and follow the same advances, in whole milliseconds as `Date.now()`
 * gives them.
 */
export function manualClock(start = 0, wallStart = MANUAL_WALL_START) {
  let now = start
  let wallStep = 0
  let sequence = 0
  const timers = new Map<number, { at: number; fire: () => void }>()

  const nextDue = (until: number) => {
    let found: [number, { at: number; fire: () => void }] | undefined
    for (const entry of timers) {
      if (entry[1].at <= until && (!found || entry[1].at < found[1].at)) {
        found = entry
      }
    }
    return found
  }

  // Floored before the epoch is added: a sum that large rounds a fraction just under 1 ms up.
  const wallWhole = Math.floor(wallStart)
  const epochMs = () => wallWhole + Math.floor(wallStart - wallWhole + now - start + wallStep)

  const clock: Clock = {
    now: () => now,
    wallNow: () => new Date(epochMs()),
    epochMs,
    after(ms, fire) {
      sequence += 1
      const id = sequence
      timers.set(id, { at: now + Math.max(0, ms), fire })
      return () => {
        timers.delete(id)
      }
    },
  }

  return {
    clock,
    /** Moves time on by `ms`, firing each timer due on the way at its own time, oldest first. */
    advance(ms: number) {
      const until = now + ms
      for (let due = nextDue(until); due; due = nextDue(until)) {
        timers.delete(due[0])
        now = due[1].at
        due[1].fire()
      }
      now = until
    },
    /** Moves the wall readings by `ms`, as a clock change does; monotonic time and timers stay. */
    stepWall(ms: number) {
      wallStep += ms
    },
    /** When the earliest pending timer fires, if any. */
    nextAt() {
      return nextDue(Number.POSITIVE_INFINITY)?.[1].at
    },
  }
}

/**
 * Real time run `speed` times faster, for a running process under test: a 15 s wait takes 1.5 s at
 * 10. Timers set further than `dropAfterMs` (clock time) ahead never fire, so a test can show
 * that something happened without them.
 */
export function fastClock(speed: number, dropAfterMs = Number.POSITIVE_INFINITY): Clock {
  const origin = performance.now()
  const wallOrigin = Date.now()
  const now = () => (performance.now() - origin) * speed
  const wallWhole = Math.floor(wallOrigin)
  const epochMs = () => wallWhole + Math.floor(wallOrigin - wallWhole + now())
  return {
    now,
    wallNow: () => new Date(epochMs()),
    epochMs,
    after(ms, fire) {
      if (ms > dropAfterMs) {
        return () => undefined
      }
      const timer = setTimeout(fire, ms / speed)
      return () => clearTimeout(timer)
    },
  }
}

/**
 * The real clock as the globals are when this is called. A subject built before a test mocks
 * `Date` or `performance.now` takes this to keep reading real time afterwards.
 */
export function capturedClock(): Clock {
  const RealDate = Date
  const dateNow = Date.now
  const performanceNow = performance.now.bind(performance)
  const realSetTimeout = setTimeout
  const realClearTimeout = clearTimeout
  return {
    now: () => performanceNow(),
    wallNow: () => new RealDate(),
    epochMs: () => dateNow(),
    after(ms, fire) {
      const timer = realSetTimeout(fire, ms)
      return () => realClearTimeout(timer)
    },
  }
}

let installed: { clock: Clock; remove: () => void } | undefined

function install(clock: Clock | undefined) {
  installed?.remove()
  installed = clock ? { clock, remove: installClock(clock) } : undefined
}

/**
 * Installs the real clock for the rest of this test file's process. Call it once at the top of a
 * file whose subject reads time and whose tests leave time alone or mock the globals.
 */
export function useSystemClock() {
  install(systemClock)
}

const swapped = new WeakSet<object>()

/**
 * Installs `clock` until the test ends, then puts back whichever clock was installed before the
 * test's first call. Call it again within a test to change the clock between steps.
 */
export function useClock(t: Pick<TestContext, 'after'>, clock: Clock) {
  if (!swapped.has(t)) {
    swapped.add(t)
    const earlier = installed?.clock
    t.after(() => install(earlier))
  }
  install(clock)
}

/** Runs `work` with `clock` installed, then puts back whichever clock was installed before. */
export async function withClock<T>(clock: Clock, work: () => Promise<T>): Promise<T> {
  const earlier = installed?.clock
  install(clock)
  try {
    return await work()
  } finally {
    install(earlier)
  }
}
