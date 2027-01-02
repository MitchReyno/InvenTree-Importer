import type { ProcessingJobDto } from '@invimport/contracts'
import type { Standing } from '#/queries/standing'
import { SessionState } from './SessionState'

/**
 * A session's state by Processing alone, while its history hasn't been read. A parked lot's own wait
 * isn't its session's, so that one's state waits for the history.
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
  if (
    !job?.session_state ||
    job.parked ||
    (attemptId !== undefined && attemptId !== job.attempt_id)
  ) {
    return null
  }

  return (
    <section aria-label="Session details">
      <SessionState facts={job} standing={standing} />
    </section>
  )
}
