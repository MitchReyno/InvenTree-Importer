import { sleep } from '#/time/clock.ts'

/**
 * A runner's stop and the attempts still in flight when it stops. An attempt checks the stop in
 * its claim's transaction just before it writes the claim: a stop seen there means nothing is
 * claimed, but a claim already under way may still commit. Either way the runner exits only after
 * every attempt ends, so an apply child it launched is reaped and its host claim released first.
 */
export interface RunnerLifecycle {
  stopping(): boolean
  /** Starts nothing more; an apply already running goes on to its end. */
  stop(): void
  /**
   * Stops, and tells a running apply child to end at its next step, for a runner that may no longer
   * own its deployment. `settled` then rejects with the first such error.
   */
  fail(error: Error): void
  /** Aborted by `fail`. One aborted before a child is forked means it never is. */
  readonly halt: AbortSignal
  /** Waits, or returns early once the runner is stopping. */
  pause(ms: number): Promise<void>
  /** Runs one attempt, counted until it ends. */
  track<T>(attempt: () => Promise<T>): Promise<T>
  /** Resolves once no counted attempt is running, however long that takes. */
  settled(): Promise<void>
}

export function runnerLifecycle(): RunnerLifecycle {
  const stopped = new AbortController()
  const halted = new AbortController()
  let failure: Error | undefined
  const running = new Set<Promise<unknown>>()

  return {
    halt: halted.signal,

    stopping: () => stopped.signal.aborted,

    stop() {
      stopped.abort()
    },

    fail(error) {
      failure ??= error
      stopped.abort()
      halted.abort()
    },

    async pause(ms) {
      await sleep(ms, { signal: stopped.signal }).catch((error: unknown) => {
        if (!stopped.signal.aborted) {
          throw error
        }
      })
    },

    async track<T>(attempt: () => Promise<T>) {
      const work = attempt()
      running.add(work)
      try {
        return await work
      } finally {
        running.delete(work)
      }
    },

    async settled() {
      while (running.size) {
        await Promise.allSettled([...running])
      }
      if (failure) {
        throw failure
      }
    },
  }
}
