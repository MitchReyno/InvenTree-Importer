/**
 * Time for code that reads it, passed in so tests control it. `now` is monotonic milliseconds for
 * intervals and deadlines, not a date: a wall clock stepping back can't stretch a wait. The wall
 * readings are for stamps and for times another process or a later run compares. Entry points pass
 * `systemClock`.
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

/** The process's clock. Each member reads its global when called, so a test's mock of one applies. */
export const systemClock: Clock = {
  now: () => performance.now(),
  wallNow: () => new Date(),
  epochMs: () => Date.now(),
  after(ms, fire) {
    const timer = setTimeout(fire, ms)
    return () => clearTimeout(timer)
  },
}
