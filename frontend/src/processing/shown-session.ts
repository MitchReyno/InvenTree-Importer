import type {
  ProcessingJobDto,
  SessionHistoryAttemptDto,
  SessionHistoryDto,
} from '@invimport/contracts'
import { worstStanding, type Standing } from '#/queries/standing'
import { attemptFailed } from '#/agents/failed-session'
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

const NOT_STARTED: ReadonlySet<SessionHistoryAttemptDto['state']> = new Set([
  'unclaimed',
  'queued',
  'waiting_for_capacity',
])
const WAITING_ON_OPERATOR: ReadonlySet<SessionHistoryAttemptDto['state']> = new Set([
  'waiting_for_user',
  'waiting_for_login',
])

/** Whether an attempt's session can record nothing more; a cancelled one winds down first. */
function stopped(attempt: Pick<SessionHistoryAttemptDto, 'state' | 'session_state'>) {
  return (
    !attemptUnderWay(attempt) &&
    attempt.session_state !== 'running' &&
    attempt.session_state !== 'cancelling'
  )
}

/** Whether an attempt may still do more, so the page's header says how it stands. */
export function attemptUnderWay({ state }: Pick<SessionHistoryAttemptDto, 'state'>) {
  return state === 'running' || NOT_STARTED.has(state) || WAITING_ON_OPERATOR.has(state)
}

/**
 * What a session with an empty history is doing: nothing to add where a failure or a wait for the
 * operator already says so. Each claim needs both reads available, and "recorded nothing" also an
 * up-to-date history listing a session that has stopped. Otherwise it is unread.
 */
export function emptySession(
  { attempt, running, standing }: ShownSession,
  listed: Pick<SessionHistoryAttemptDto, 'state' | 'session_state'> | undefined,
  historyStanding: Standing,
) {
  if (attemptFailed(attempt) || WAITING_ON_OPERATOR.has(attempt.state)) {
    return null
  }
  if (worstStanding([standing, historyStanding]) === 'unavailable') {
    return 'unread'
  }
  if (!attemptUnderWay(attempt)) {
    return historyStanding === 'current' && listed && stopped(listed) ? 'ended' : 'unread'
  }
  return running ? 'working' : 'waiting'
}

/**
 * The job whose session a view names, for what Processing alone can say of it before its history
 * is read. A parked lot's own wait isn't its session's, so that one waits for the history.
 */
export function unreadSession(job: ProcessingJobDto | undefined, attemptId: string | undefined) {
  const named = attemptId === undefined || attemptId === job?.attempt_id
  return job?.session_state && !job.parked && named ? job : undefined
}
