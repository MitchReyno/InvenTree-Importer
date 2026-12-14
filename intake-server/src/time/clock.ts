/**
 * Time for code that schedules or expires work, passed in so tests control it. `now` is monotonic
 * milliseconds for intervals and deadlines, not a date: a wall clock stepping back can't stretch a
 * wait. Entry points pass `systemClock`.
 */
export interface Clock {
  /** Monotonic milliseconds; only differences between readings mean anything. */
  now(): number
  /** Calls `fire` once, `ms` from now. Returns a function that cancels it if it hasn't fired. */
  after(ms: number, fire: () => void): () => void
}

/** The process's clock: `performance.now` and `setTimeout`. */
export const systemClock: Clock = {
  now: () => performance.now(),
  after(ms, fire) {
    const timer = setTimeout(fire, ms)
    return () => clearTimeout(timer)
  },
}
