import type {
  ProcessingJobDto,
  SessionHistoryAttemptDto,
  SessionHistoryDto,
} from '@invimport/contracts'
import type { Standing } from '#/queries/standing'
import { attemptsOldestFirst } from './session-history'

/** The attempt a session's views are about, and how what they say of it stands. */
export type ShownSession = {
  attempt: SessionHistoryAttemptDto
  standing: Standing
  /** The attempt is at work. A cancelled one's session can read as running until it stops. */
  running: boolean
}

/**
 * The attempt a session's drawer and page are about. Processing says first how the session it
 * names stands, so its state and that read's standing win; the history describes any other.
 */
export function shownSession(
  session: SessionHistoryDto['session'],
  historyStanding: Standing,
  processing: { job: ProcessingJobDto | undefined; standing: Standing },
): ShownSession {
  const listed =
    session.attempts.find(({ id }) => id === session.current_attempt_id) ??
    attemptsOldestFirst(session.attempts).at(-1)!
  const { job } = processing
  const named = job?.attempt_id === listed.id
  const attempt = named
    ? {
        ...listed,
        // A parked lot waits for the operator itself; its session doesn't.
        state: job.parked ? listed.state : job.state,
        session_state: job.session_state ?? listed.session_state,
        continuation: job.continuation ?? listed.continuation,
      }
    : listed

  return {
    attempt,
    standing: named ? processing.standing : historyStanding,
    running:
      attempt.session_state === 'running' &&
      attempt.state !== 'cancelled' &&
      attempt.state !== 'superseded',
  }
}
