import type { ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

/** Releases a test's resources once it ends. */
export type Own = (release: () => Promise<void>) => void

/**
 * Releases each owned resource in reverse order of acquisition once the test ends, so a worker
 * stops before the database it uses is dropped. `t.after` hooks run in registration order, so a
 * fixture registered with its own hook is disposed before anything acquired after it.
 */
export function ownedResources(t: { after: (fn: () => Promise<void>) => void }): Own {
  const releases: (() => Promise<void>)[] = []
  t.after(async () => {
    // A release that fails (a worker whose exit isn't confirmed) keeps everything acquired
    // before it, such as the database that worker may still use, and the test reports it.
    const ordered = releases.reverse()
    for (const [index, release] of ordered.entries()) {
      try {
        await release()
      } catch (error) {
        throw new Error(
          `test_cleanup_stopped: ${ordered.length - index - 1} earlier resources kept`,
          {
            cause: error,
          },
        )
      }
    }
  })
  return (release) => {
    releases.push(release)
  }
}

/** How long a child gets to exit after each signal. */
const STOP_GRACE_MS = 15_000

/**
 * Sends SIGTERM, then SIGKILL if the child hasn't exited within the grace period, and returns
 * once it is reaped. An unreaped child may still use its database, so that throws instead.
 */
export async function stopChild(child: ChildProcess, graceMs = STOP_GRACE_MS) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  // Settles on exit, or on a spawn failure, which emits `error` and no `exit`.
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
    child.once('error', () => resolve())
  })
  const exitsWithin = () =>
    Promise.race([exited.then(() => true), delay(graceMs).then(() => false)])

  child.kill('SIGTERM')
  if (await exitsWithin()) {
    return
  }
  child.kill('SIGKILL')
  if (!(await exitsWithin())) {
    throw new Error(`child_not_reaped:${child.pid}`)
  }
}
