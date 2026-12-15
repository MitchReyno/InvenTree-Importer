import type { ChildProcess } from 'node:child_process'

import { testCleanup, type TestHooks } from './cleanup.ts'

/** Releases a test's resources once it ends. */
export type Own = (release: () => Promise<void>) => void

/**
 * Releases each owned resource in reverse order of acquisition once the test ends, so a worker
 * stops before the database it uses is dropped. Takes either runner's test context. Cleanup
 * registered through `testCleanup` runs in registration order, so a fixture registered with its
 * own hook is disposed before anything acquired after it.
 *
 * By default a release that fails (a worker whose exit isn't confirmed) keeps everything acquired
 * before it, such as the database that worker may still use, and the test reports it. With
 * `continuePastFailure`, for resources that don't depend on one another, every release still runs
 * and the failures are reported together.
 */
export function ownedResources(
  t: {
    after?: (fn: () => Promise<void>) => void
    onTestFinished?: (fn: () => Promise<void>) => void
  },
  options: { continuePastFailure?: boolean } = {},
): Own {
  const releases: (() => Promise<void>)[] = []
  // The one hook registered here is async, so a context that takes only async hooks fits.
  testCleanup(t as TestHooks).after(async () => {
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

  const exitsWithin = () => settlesWithin(exited, graceMs)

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

/**
 * Releases a detached child's whole process group: call it at spawn, so the exit is watched from
 * the start. Its release sends `SIGKILL` to the group and waits up to `graceMs` for the leader to
 * exit; a group already gone is fine, any other signal error throws.
 */
export function killedGroup(child: ChildProcess, graceMs = STOP_GRACE_MS) {
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
    child.on('error', () => {
      if (child.pid === undefined) {
        resolve()
      }
    })
  })

  return async () => {
    if (child.pid === undefined) {
      return
    }
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      return
    }
    if (!(await settlesWithin(exited, graceMs))) {
      throw new Error(`group_not_reaped:${child.pid}`)
    }
  }
}

/**
 * Whether `settling` settles, either way, within `ms`. The deadline's timer is cleared once it
 * does, so a release that finishes early leaves nothing holding the process open.
 */
export async function settlesWithin(settling: Promise<unknown>, ms: number) {
  // The global timer, so a test's fake clock advances the deadline.
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  try {
    return await Promise.race([
      settling.then(
        () => true,
        () => true,
      ),
      deadline,
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** How long a released task gets to settle after it is aborted. */
const JOIN_MS = 30_000

/**
 * Starts a task, such as a session turn, owned from its start: once the test ends, its release
 * aborts the task and waits for it to settle before anything acquired earlier is released. A task
 * that hasn't settled within `joinMs` throws, which keeps those earlier resources. Its rejection
 * is observed at once, so a test that fails first reports no unhandled rejection; awaiting the
 * returned promise still rejects.
 */
export function ownedTask<T>(
  own: Own,
  start: (signal: AbortSignal) => Promise<T>,
  joinMs = JOIN_MS,
): Promise<T> {
  const abort = new AbortController()
  const task = start(abort.signal)
  task.catch(() => {})
  own(async () => {
    abort.abort()
    if (!(await settlesWithin(task, joinMs))) {
      throw new Error('task_not_joined')
    }
  })
  return task
}
