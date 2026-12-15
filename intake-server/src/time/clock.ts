/**
 * Time for code that reads it, behind one interface so tests control it. `now` is monotonic
 * milliseconds for intervals and deadlines, not a date: a wall clock stepping back can't stretch a
 * wait. The wall readings are for stamps and for times another process or a later run compares.
 * Code reads `clock`; entry points install `systemClock` through `time/install.ts`.
 */
export interface Clock {
  /** Monotonic milliseconds; only differences between readings mean anything. */
  now(): number
  /** Wall time as a date. */
  wallNow(): Date
  /** Wall time as milliseconds since the epoch. */
  epochMs(): number
  /** Calls `fire` once, `ms` from now. Returns a function that cancels it if it hasn't fired. */
  after(ms: number, fire: () => void): () => void
}

/** The real clock. Each member reads its global when called, so a test's mock of one applies. */
export const systemClock: Clock = {
  now: () => performance.now(),
  wallNow: () => new Date(),
  epochMs: () => Date.now(),
  after(ms, fire) {
    const timer = setTimeout(fire, ms)
    return () => clearTimeout(timer)
  },
}

let installed: { clock: Clock } | undefined

/** When this process started, on the wall clock. Entry points pass it to code that records it. */
export function processStartedAt(): Date {
  return new Date(performance.timeOrigin)
}

/**
 * Installs the process's clock and returns the function that removes it. There is no default: a
 * process or test that installs none fails at its first read, not silently on real time.
 */
export function installClock(next: Clock): () => void {
  if (installed) {
    throw new Error('clock_already_installed')
  }
  const mine = { clock: next }
  installed = mine
  return () => {
    if (installed === mine) {
      installed = undefined
    }
  }
}

function current(): Clock {
  if (!installed) {
    throw new Error('clock_not_installed')
  }
  return installed.clock
}

/** The process's clock. Each member reads whichever clock is installed when it is called. */
export const clock: Clock = {
  now: () => current().now(),
  wallNow: () => current().wallNow(),
  epochMs: () => current().epochMs(),
  after: (ms, fire) => current().after(ms, fire),
}
