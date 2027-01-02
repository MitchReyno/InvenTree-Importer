import type { SessionHistoryAttemptDto } from '@invimport/contracts'

export const FAILED_SESSION_STATES = new Set([
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/** Whether an attempt has a failure to show, from its record or its session's state. */
export function attemptFailed(
  attempt: Pick<SessionHistoryAttemptDto, 'failure' | 'session_state'>,
) {
  return attempt.failure !== undefined || FAILED_SESSION_STATES.has(attempt.session_state ?? '')
}
