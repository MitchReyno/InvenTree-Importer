import { setTimeout as delay } from 'node:timers/promises'

/**
 * The turns this worker is running. Shutdown waits for them, and a recheck leaves their attempts
 * alone until every run of that attempt has finished. A duplicate run settles on its own and must
 * not uncover the run that is still driving.
 */
export function drivingTurns() {
  const turns = new Set<Promise<unknown>>()
  const running = new Map<string, number>()
  const driving = new Set<string>()

  return {
    track<T>(attemptId: string, turn: Promise<T>) {
      const count = (running.get(attemptId) ?? 0) + 1
      running.set(attemptId, count)
      driving.add(attemptId)
      turns.add(turn)

      const forget = () => {
        turns.delete(turn)
        const left = (running.get(attemptId) ?? 1) - 1
        if (left <= 0) {
          running.delete(attemptId)
          driving.delete(attemptId)
          return
        }
        running.set(attemptId, left)
      }

      turn.then(forget, forget)
      return turn
    },

    /** Attempt ids with a turn that has not settled. Callers read this set; they do not copy it. */
    drivingAttemptIds() {
      return driving
    },

    /** Waits for every running turn to settle, for at most `boundMs`. */
    async settle(boundMs: number) {
      const bound = new AbortController()
      const settledTurns = Promise.allSettled([...turns])
      const expiry = delay(boundMs, undefined, { signal: bound.signal }).catch(() => undefined)
      await Promise.race([settledTurns, expiry])
      bound.abort()
    },
  }
}
