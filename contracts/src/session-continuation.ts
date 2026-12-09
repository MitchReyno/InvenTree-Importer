import type { SessionStateDto } from './sessions.ts'

/**
 * Session states a new inbox item resumes: the intake server's wake sweep (`wakePendingSessions`)
 * and `queueSessionResume` queue only these.
 */
export const RESUMES_ON_MESSAGE = [
  'waiting_input',
  'finished',
  'interrupted',
] as const satisfies readonly SessionStateDto[]

/** What decides whether, and how, a session can go on. */
export type SessionContinuationFacts = {
  state: SessionStateDto
  /**
   * Its attempt is still a job's current one (the Processing read's `attempt_id`). Start fresh, a
   * retry or a restart moves the job to a newer attempt, and only the newest is ever woken.
   */
  current: boolean
  /** The batch's agents are paused: nothing is woken or claimed until Resume. */
  paused: boolean
  /** The batch is archived: it takes no messages and starts nothing until it is resumed. */
  archived: boolean
}

/**
 * What continues a session now:
 * - `replaced`: a newer attempt took over; this one is history and never continues.
 * - `archived`: resuming the batch comes first.
 * - `paused`: a message or the queue would continue it, but only once the batch resumes.
 * - `message`: a message resumes it.
 * - `queued`: it is already queued to continue.
 * - `running`: a turn is still settling; wait for it.
 * - `fresh`: it never runs again; a fresh session takes over.
 * - `sign_in`: the agent must be signed in again, then a fresh session takes over.
 */
export type SessionContinuation =
  'replaced' | 'archived' | 'paused' | 'message' | 'queued' | 'running' | 'fresh' | 'sign_in'

const BY_STATE: Record<SessionStateDto, SessionContinuation> = {
  waiting_input: 'message',
  finished: 'message',
  interrupted: 'message',
  queued: 'queued',
  waiting_for_capacity: 'queued',
  running: 'running',
  cancelling: 'running',
  failed: 'fresh',
  resume_unavailable: 'fresh',
  cancelled: 'fresh',
  waiting_for_login: 'sign_in',
}

/** The one rule for what continues a session, used by the server's advice and every page. */
export function sessionContinuation(facts: SessionContinuationFacts): SessionContinuation {
  if (!facts.current) {
    return 'replaced'
  }
  if (facts.archived) {
    return 'archived'
  }
  const own = BY_STATE[facts.state]
  if (facts.paused && (own === 'message' || own === 'queued')) {
    return 'paused'
  }

  return own
}
