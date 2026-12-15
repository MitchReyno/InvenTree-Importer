import { testCleanup, type TestHooks } from '@invimport/test-kit'
import type { Clock } from '../../src/time/clock.ts'
import * as time from '../../src/time/clock.ts'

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

// The deployment smoke tests run these helpers over a previous image's sources. One from before the
// process-wide clock has no `installClock`, and its code reads no installed clock.
const installClock: ((clock: Clock) => () => void) | undefined = Reflect.get(time, 'installClock')

let installed: { clock: Clock; remove: () => void } | undefined

function install(clock: Clock | undefined) {
  installed?.remove()
  installed = clock && installClock ? { clock, remove: installClock(clock) } : undefined
}

/** A stretch of a test with its own clock: what to put back when it ends. */
interface Scope {
  earlier: Clock | undefined
}

const scopes: Scope[] = []

function open(): Scope {
  const scope = { earlier: installed?.clock }
  scopes.push(scope)
  return scope
}

/** Ends `scope` and any opened inside it. One already ended with an outer scope changes nothing. */
function close(scope: Scope) {
  const at = scopes.indexOf(scope)
  if (at === -1) {
    return
  }
  scopes.length = at
  install(scope.earlier)
}

/**
 * Installs the real clock for the rest of this test file's process. Call it once at the top of a
 * file whose subject reads time and whose tests leave time alone or mock the globals.
 */
export function useSystemClock() {
  install(time.systemClock)
}

const testScopes = new WeakMap<object, Scope>()

/**
 * Installs `clock` until the test ends, then puts back whichever clock was installed before the
 * test's first call. Call it again within a test to change the clock between steps.
 */
export function useClock(t: TestHooks, clock: Clock) {
  const live = testScopes.get(t)
  // A scope that ended with an outer `withClock` no longer restores anything; start another.
  if (!live || !scopes.includes(live)) {
    const scope = open()
    testScopes.set(t, scope)
    testCleanup(t).after(() => close(scope))
  }
  install(clock)
}

/** Runs `work` with `clock` installed, then puts back whichever clock was installed before. */
export async function withClock<T>(clock: Clock, work: () => Promise<T>): Promise<T> {
  const scope = open()
  install(clock)
  try {
    return await work()
  } finally {
    close(scope)
  }
}

/**
 * Calls `fn` with the real clock after its arguments. The VM smoke tests mount these files over
 * an app image, and one built while these functions took a clock still needs it there; a current
 * one ignores the extra argument. Pass every argument the older signature had before its clock.
 */
export function withLegacyClock<A extends unknown[], R>(fn: (...args: A) => R, ...args: A): R {
  const withClockLast = fn as (...all: unknown[]) => R
  return withClockLast(...args, time.systemClock)
}

/** The same for a function that took the clock as an option: spread it into the options. */
export const legacyClockOption: object = { clock: time.systemClock }
