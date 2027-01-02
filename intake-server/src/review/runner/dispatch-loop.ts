import { keyedFailureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'
import { retryDelayMs, waitReason, type DispatchAttempt } from './dispatch-wait.ts'
import { RunnerLockLostError } from './runner-lock.ts'
import type { RunnerLifecycle } from './runner-lifecycle.ts'
import { WriterBusyError } from './runner.service.ts'

/** A dispatch the loop takes. */
export interface TakenDispatch {
  id: string
  runId: string
}

/** What the loop does with dispatches; `runnerSteps` makes a real runner's. */
export interface DispatchSteps<D extends TakenDispatch> {
  /** Settles what an earlier runner left; rejects while something of it may still send. */
  recover(): Promise<void>
  /** The oldest queued dispatch. */
  next(): Promise<D | undefined>
  attempt(dispatch: D): Promise<DispatchAttempt<unknown>>
  /** Settles a dispatch whose attempt failed for good. */
  refuse(dispatch: D): Promise<void>
}

/** How often the loop looks for a dispatch when none is queued. */
const IDLE_MS = 500

/** The runner's own configuration is wrong, so the dispatch waits for a runner with the right one. */
const RUNNER_REFUSED = 'apply_runner_profile_refused'

/** Whether the runner must end: another may have its deployment, or its configuration is wrong. */
function endsRunner(error: unknown) {
  return (
    error instanceof RunnerLockLostError ||
    (error instanceof Error && error.message === RUNNER_REFUSED)
  )
}

/** Why the loop tries again later, or null for a failure that won't pass by waiting. */
function passingReason(error: unknown) {
  return error instanceof WriterBusyError ? error.message : waitReason(error)
}

/**
 * Takes dispatches one at a time, oldest first, and tries each until it is decided, so one that
 * waits holds back those behind it, which need the same writer. First it settles what an earlier
 * runner left claimed. Returns once the runner is stopping, and rejects when the runner must end.
 * `recovered` is told once nothing of an earlier runner can still send.
 */
export async function dispatchLoop<D extends TakenDispatch>(
  steps: DispatchSteps<D>,
  lifecycle: Pick<RunnerLifecycle, 'stopping' | 'pause'>,
  recovered: () => void,
) {
  const reads = keyedFailureRun({
    failed: 'manual_dispatch_read_waiting',
    recovered: 'manual_dispatch_read_resumed',
  })
  const waits = keyedFailureRun({
    failed: 'manual_dispatch_waiting',
    recovered: 'manual_dispatch_resumed',
  })

  /** Runs `read` until it succeeds, or gives undefined as the runner stops. */
  async function untilRead<T>(name: string, read: () => Promise<T>): Promise<T | undefined> {
    for (let failures = 0; !lifecycle.stopping(); failures += 1) {
      try {
        const result = await read()
        reads.succeeded(name, { read: name })
        return result
      } catch (error) {
        if (endsRunner(error)) {
          throw error
        }
        reads.failed(name, { read: name, reason: passingReason(error), error })
        await lifecycle.pause(retryDelayMs(failures))
      }
    }
    return undefined
  }

  /** One attempt: whether the dispatch is decided, or why it must be tried again. */
  async function tryOnce(dispatch: D) {
    const named = { dispatch_id: dispatch.id, run_id: dispatch.runId }
    try {
      const outcome = await steps.attempt(dispatch)
      return outcome.kind === 'decided' ? null : outcome.reason
    } catch (error) {
      if (endsRunner(error)) {
        throw error
      }
      log.error({ event: 'manual_dispatch_failed', ...named, error })
    }
    try {
      await steps.refuse(dispatch)
      return null
    } catch (error) {
      if (endsRunner(error)) {
        throw error
      }
      return passingReason(error) ?? 'dispatch_not_settled'
    }
  }

  async function decide(dispatch: D) {
    const named = { dispatch_id: dispatch.id, run_id: dispatch.runId }
    for (let tries = 0; !lifecycle.stopping(); tries += 1) {
      const reason = await tryOnce(dispatch)
      if (!reason) {
        waits.succeeded(dispatch.id, named)
        return
      }
      if (!lifecycle.stopping()) {
        waits.failed(dispatch.id, { ...named, reason })
        await lifecycle.pause(retryDelayMs(tries))
      }
    }
  }

  await untilRead('claimed', steps.recover)
  if (lifecycle.stopping()) {
    return
  }
  recovered()
  while (!lifecycle.stopping()) {
    const dispatch = await untilRead('queued', steps.next)
    if (dispatch) {
      await decide(dispatch)
    } else {
      await lifecycle.pause(IDLE_MS)
    }
  }
}
