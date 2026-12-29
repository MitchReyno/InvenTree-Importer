import { briefFailures } from '#/db/brief-failures.ts'
import { sleep } from '#/time/clock.ts'

/** Between the end of one pass and the start of the next. */
const PASS_INTERVAL_MS = 500

/** One piece of a pass, which the next pass can safely repeat. */
export interface PassStep {
  /** Names the step in its failure records. */
  name: string
  run: () => Promise<unknown>
}

/**
 * The session worker's loop: each pass runs the steps in order until `signal` aborts, which ends
 * the pass before its next step. A step that fails briefly is left for the next pass and never
 * holds up the others. Any other failure, or one that lasts, rejects. `afterPass` starts work that
 * runs beside the loop.
 */
export async function runWorkerPasses(
  steps: readonly PassStep[],
  afterPass: () => void,
  signal: AbortSignal,
) {
  const guarded = steps.map(({ name, run }) => ({
    run,
    failures: briefFailures(
      { failed: 'session_worker_step_retrying', recovered: 'session_worker_step_recovered' },
      { step: name },
    ),
  }))
  while (!signal.aborted) {
    for (const { run, failures } of guarded) {
      if (signal.aborted) {
        return
      }
      await failures.attempt(run)
    }
    if (signal.aborted) {
      return
    }
    afterPass()
    await sleep(PASS_INTERVAL_MS, { signal }).catch(() => undefined)
  }
}
