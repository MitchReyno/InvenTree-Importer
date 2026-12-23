import { log } from '#/events/log.ts'
import { holdForReleases } from './release-hold.ts'

/**
 * Photo releases for host sessions, whose CLI reads its replies straight from the tool server: the
 * server hands the image over, so it records the release. Only the hold is kept in memory; what a
 * citation may name is always read from the database.
 */
export function hostReleases(
  record: (attemptId: string, viewSeq: string) => Promise<void>,
  holdMs?: number,
) {
  /** Each attempt's releases that have not settled. */
  const pending = new Map<string, Set<Promise<void>>>()

  const settled = (attemptId: string, release: Promise<void>) => {
    const releases = pending.get(attemptId)
    releases?.delete(release)
    if (releases?.size === 0) {
      pending.delete(attemptId)
    }
  }

  return {
    /** Starts recording a view whose reply was written out in full. */
    release(attemptId: string, viewSeq: string) {
      const release: Promise<void> = record(attemptId, viewSeq)
        .catch((error: unknown) => {
          log.warn({
            event: 'view_release_failed',
            attempt_id: attemptId,
            view_seq: viewSeq,
            error,
          })
        })
        .then(() => settled(attemptId, release))
      const releases = pending.get(attemptId) ?? new Set()
      pending.set(attemptId, releases.add(release))
    },
    /** Waits, within the bound, for the attempt's releases under way now, not for later ones. */
    async hold(attemptId: string) {
      const releases = pending.get(attemptId)
      if (releases) {
        await holdForReleases(Promise.all(releases), holdMs)
      }
    },
  }
}
