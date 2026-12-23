import type { ServerResponse } from 'node:http'
import { log } from '#/events/log.ts'
import type { SessionToolOutput } from './session-tool-context.ts'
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

  /** Starts recording a view whose reply was written out in full. */
  const release = (attemptId: string, viewSeq: string) => {
    const recording: Promise<void> = record(attemptId, viewSeq)
      .catch((error: unknown) => {
        log.warn({
          event: 'view_release_failed',
          attempt_id: attemptId,
          view_seq: viewSeq,
          error,
        })
      })
      .then(() => settled(attemptId, recording))
    const releases = pending.get(attemptId) ?? new Set()
    pending.set(attemptId, releases.add(recording))
  }

  return {
    release,
    /** Waits, within the bound, for the attempt's releases under way now, not for later ones. */
    async hold(attemptId: string) {
      const releases = pending.get(attemptId)
      if (releases) {
        await holdForReleases(Promise.all(releases), holdMs)
      }
    },
    /**
     * Follows one HTTP response, which may answer several calls. `finish` means all of it was
     * handed over, so its photo views are released then; a client gone earlier gets no release.
     */
    follow(attemptId: string, response: Pick<ServerResponse, 'once'>) {
      /** By request ID: the transport sends one reply for each. */
      const views = new Map<string | number, string | undefined>()
      response.once('finish', () => {
        for (const view of views.values()) {
          if (view) {
            release(attemptId, view)
          }
        }
      })
      return {
        answered(requestId: string | number, tool: string, output: SessionToolOutput) {
          views.set(requestId, tool === 'fetch_evidence' ? imageView(output) : undefined)
        },
      }
    },
  }
}

/** The view of an image reply, which a citation needs released; undefined for any other reply. */
function imageView({ result, images }: SessionToolOutput) {
  return result.ok && images?.length ? result.view_seq : undefined
}
