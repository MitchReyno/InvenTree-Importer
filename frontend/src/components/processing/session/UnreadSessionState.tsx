import type { ProcessingJobDto } from '@invimport/contracts'
import type { Standing } from '#/queries/standing'
import { unreadSession } from '#/processing/shown-session'
import { SessionState } from './SessionState'

/**
 * A session's state by Processing alone, while its history hasn't been read.
 */
export function UnreadSessionState({
  job,
  standing,
  attemptId,
}: {
  job: ProcessingJobDto | undefined
  standing: Standing
  /** The session the view names, which may not be the job's own. */
  attemptId?: string
}) {
  const unread = unreadSession(job, attemptId)
  if (!unread) {
    return null
  }

  return (
    <section aria-label="Session details">
      <SessionState facts={unread} standing={standing} />
    </section>
  )
}
