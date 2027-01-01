/**
 * A runner's stop and the attempts still in flight when it stops. An attempt checks the stop in
 * its claim's transaction just before it writes the claim: a stop seen there means nothing is
 * claimed, but a claim already under way may still commit. Either way the runner exits only after
 * every attempt ends, so an apply child it launched is reaped and its host claim released first.
 */
export interface RunnerLifecycle {
  stopping(): boolean
  stop(): void
  /** Runs one attempt, counted until it ends. */
  track<T>(attempt: () => Promise<T>): Promise<T>
  /** Resolves once no counted attempt is running, however long that takes. */
  settled(): Promise<void>
}

export function runnerLifecycle(): RunnerLifecycle {
  let stopping = false
  const running = new Set<Promise<unknown>>()

  return {
    stopping: () => stopping,

    stop() {
      stopping = true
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
    },
  }
}

/** The part of DBOS a runner's stop uses. */
interface Drained {
  shutdown(options: { workflowCompletionTimeoutMS: number }): Promise<void>
}

/**
 * Stops a runner's work: DBOS's drain, which gives up after `completionMs`, then every attempt
 * still running, without a limit, since an apply child must be reaped before the runner exits.
 */
export async function drainRunner(dbos: Drained, lifecycle: RunnerLifecycle, completionMs: number) {
  lifecycle.stop()
  await dbos.shutdown({ workflowCompletionTimeoutMS: completionMs })
  await lifecycle.settled()
}
