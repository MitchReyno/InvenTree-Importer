import type { Clock } from '../../src/time/clock.ts'

/** A clock that moves only when the test advances it, firing due timers in time order. */
export function manualClock(start = 0) {
  let now = start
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

  const clock: Clock = {
    now: () => now,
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
  return {
    now: () => (performance.now() - origin) * speed,
    after(ms, fire) {
      if (ms > dropAfterMs) {
        return () => undefined
      }
      const timer = setTimeout(fire, ms / speed)
      return () => clearTimeout(timer)
    },
  }
}
