/** How long cleanup waits for the work a test started once every latch is released. */
const DRAIN_MS = 15_000

/**
 * Latches a test's drivers wait on, and the work the test started, so cleanup can always let
 * them go: register each latch and each claim as soon as it exists, and call `drain` in the same
 * `finally` as the fixture's disposal, before it. A driver waiting on a latch also stops when its
 * turn is aborted, so the runner's own deadline never keeps a turn waiting.
 */
export function testLatches() {
  const releases: (() => void)[] = []
  const work: Promise<unknown>[] = []
  return {
    /** A latch a driver waits on (`wait(context.signal)`) until the test calls `release`. */
    latch() {
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      releases.push(release)
      return {
        release,
        wait: (signal?: AbortSignal) =>
          new Promise<void>((resolve, reject) => {
            const aborted = () => reject(new Error('turn_aborted'))
            if (signal?.aborted) {
              aborted()
              return
            }
            signal?.addEventListener('abort', aborted, { once: true })
            void released.then(() => {
              signal?.removeEventListener('abort', aborted)
              resolve()
            })
          }),
      }
    },
    /** Notes work the test started, such as a claim, so `drain` waits for it. */
    track<T>(started: Promise<T>) {
      work.push(started)
      return started
    },
    /** Releases every latch, then waits, bounded, for the tracked work to settle. */
    async drain() {
      for (const release of releases) {
        release()
      }
      let timer: NodeJS.Timeout | undefined
      await Promise.race([
        Promise.allSettled(work),
        new Promise((resolve) => {
          timer = setTimeout(resolve, DRAIN_MS)
        }),
      ])
      clearTimeout(timer)
    },
  }
}
