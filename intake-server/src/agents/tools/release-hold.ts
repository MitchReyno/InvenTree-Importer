import { sleep } from '#/time/clock.ts'

/**
 * Bounds the wait for a released photo view's commit before the attempt's next tool request goes
 * on; a citation of a view still uncommitted is refused as unreleased, and it can fetch again.
 */
export const RELEASE_HOLD_MS = 5_000

/** Waits for releases under way, which must not reject, for at most `holdMs` in all. */
export async function holdForReleases(releases: Promise<unknown>, holdMs = RELEASE_HOLD_MS) {
  const holdStop = new AbortController()
  try {
    await Promise.race([
      releases,
      sleep(holdMs, { signal: holdStop.signal, unref: true }).catch(() => {}),
    ])
  } finally {
    holdStop.abort()
  }
}
