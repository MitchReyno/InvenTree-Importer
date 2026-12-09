import type { ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

/** Releases a test's resources once it ends. */
export type Own = (release: () => Promise<void>) => void

/**
 * Releases each owned resource in reverse order of acquisition once the test ends, so a worker
 * stops before the database it uses is dropped. `t.after` hooks run in registration order, so a
 * fixture registered with its own hook is disposed before anything acquired after it.
 *
 * By default a release that fails (a worker whose exit isn't confirmed) keeps everything acquired
 * before it, such as the database that worker may still use, and the test reports it. With
 * `continuePastFailure`, for resources that don't depend on one another, every release still runs
 * and the failures are reported together.
 */
export function ownedResources(
  t: { after: (fn: () => Promise<void>) => void },
  options: { continuePastFailure?: boolean } = {},
): Own {
  const releases: (() => Promise<void>)[] = []
  t.after(async () => {
    const ordered = releases.reverse()
    const failures: unknown[] = []
    for (const [index, release] of ordered.entries()) {
      try {
        await release()
      } catch (error) {
        if (!options.continuePastFailure) {
          throw new Error(
            `test_cleanup_stopped: ${ordered.length - index - 1} earlier resources kept`,
            { cause: error },
          )
        }
        failures.push(error)
      }
    }
    if (failures.length) {
      throw new AggregateError(failures, `test_cleanup_failed: ${failures.length} releases failed`)
    }
  })
  return (release) => {
    releases.push(release)
  }
}

/** How long a child gets to exit after each signal. */
const STOP_GRACE_MS = 15_000

/**
 * Watches a child from its spawn and returns a stop that sends SIGTERM, then SIGKILL if it
 * hasn't exited within the grace period, and returns once it is reaped. Call it straight after
 * `spawn()`, so a spawn failure is observed while the test runs. An unreaped child may still use
 * its database, so a stop that cannot confirm the exit throws instead.
 */
export function stoppable(child: ChildProcess, graceMs = STOP_GRACE_MS) {
  // Settles on exit, or on a spawn failure, which emits `error` with no pid and no `exit`. A
  // failed signal also emits `error`, but the child is still running.
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
    child.on('error', () => {
      if (child.pid === undefined) {
        resolve()
      }
    })
  })
  const exitsWithin = () =>
    Promise.race([exited.then(() => true), delay(graceMs).then(() => false)])

  return async () => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
      return
    }
    child.kill('SIGTERM')
    if (await exitsWithin()) {
      return
    }
    child.kill('SIGKILL')
    if (!(await exitsWithin())) {
      throw new Error(`child_not_reaped:${child.pid}`)
    }
  }
}
