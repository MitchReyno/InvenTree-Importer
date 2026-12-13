import { settlesWithin, type Own } from '@invimport/test-kit/owned'

/** Thrown where a fixture would acquire something after its shutdown began. */
export class ShutdownStarted extends Error {
  constructor() {
    super('fixture_shutdown_started')
  }
}

/**
 * The one owner of a long-running fixture's startup and shutdown. Startup runs as a sequence of
 * acquisitions, each registering every resource's release through `own` as soon as it exists.
 * Shutdown stops new acquisitions, waits up to its deadline for the one in flight to finish or
 * roll back, and then releases everything in reverse order of acquisition.
 *
 * A registration that arrives after shutdown began is kept, so it is still released, and then
 * throws `ShutdownStarted`, which stops the acquisition making it. Only an acquisition still
 * unsettled at the deadline can register after the drain ends; shutdown reports that, and such a
 * registration is released at once, since nothing else will release it.
 */
export function startupOwner() {
  const releases: (() => Promise<void>)[] = []
  let stopping = false
  let drained = false
  let pending: Promise<unknown> | undefined
  let requestStop!: () => void
  const stopRequested = new Promise<void>((resolve) => {
    requestStop = resolve
  })

  const own: Own = (release) => {
    if (drained) {
      // Its failure has no report left to join; the deadline's problem has already failed the stop.
      release().catch(() => {})
      throw new ShutdownStarted()
    }
    releases.push(release)
    if (stopping) {
      throw new ShutdownStarted()
    }
  }

  async function acquire<T>(start: () => Promise<T>): Promise<T> {
    if (stopping) {
      throw new ShutdownStarted()
    }
    const running = start()
    pending = running
    try {
      return await running
    } finally {
      if (pending === running) {
        pending = undefined
      }
    }
  }

  /**
   * Releases everything, stopping at the first release that fails, as `ownedResources` does: a
   * child whose exit is unconfirmed may still use the database acquired before it. Returns the
   * problems found; an acquisition still unsettled at the deadline is one.
   */
  async function shutdown(acquisitionDeadlineMs: number) {
    stopping = true
    requestStop()
    const problems: unknown[] = []
    const inFlight = pending
    if (inFlight && !(await settlesWithin(inFlight, acquisitionDeadlineMs))) {
      problems.push(new Error('fixture_acquisition_unsettled'))
    }
    // Popped one at a time, so a release registered during the drain is still released.
    for (let release = releases.pop(); release; release = releases.pop()) {
      try {
        await release()
      } catch (error) {
        const kept = releases.length
        problems.push(
          new Error(`fixture_release_failed: ${kept} earlier resources kept`, { cause: error }),
        )
        break
      }
    }
    drained = true
    return problems
  }

  return {
    own,
    acquire,
    shutdown,
    /** Settles once shutdown begins, so a held step can end. */
    stopRequested,
    get stopping() {
      return stopping
    },
  }
}
