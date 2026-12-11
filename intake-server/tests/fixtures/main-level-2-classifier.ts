/**
 * How a level-2 browser build (as shipped on `origin/main` at a05034339) classifies a job's or
 * session's state, copied verbatim from its `frontend/src/header/workSegments.ts` (`RETAINED`,
 * `workState`, `sessionAwareState`, `workPill`), with its types reduced to strings. Tests run it
 * on this server's level-2 responses to check what an open older tab shows.
 */
type WorkState = 'queued' | 'working' | 'waiting_for_you' | 'done' | 'failed' | 'not_started' | 'paused'

const RETAINED: Record<string, WorkState> = {
  queued: 'queued',
  running: 'working',
  waiting_for_user: 'waiting_for_you',
  waiting_input: 'waiting_for_you',
  // Signing in is the operator's to do.
  waiting_for_login: 'waiting_for_you',
  waiting_for_capacity: 'queued',
  // A lot waiting for a session to take it.
  unclaimed: 'queued',
  ready: 'done',
  finished: 'done',
  confirmed: 'done',
  settled_complete: 'done',
  failed: 'failed',
  // A message or a fresh session continues it, and only the operator can give either.
  interrupted: 'waiting_for_you',
  resume_unavailable: 'failed',
  settled_incomplete: 'failed',
  recovery_required: 'failed',
  // A replaced attempt's work runs again once its subject is settled.
  superseded: 'queued',
  // Stopped by the operator: nothing is done and nothing runs until it is started again.
  cancelled: 'not_started',
  cancelling: 'working',
  stopping: 'working',
  not_requested: 'not_started',
  none: 'not_started',
  // An import step whose effect is uncertain needs the operator to check it.
  unknown: 'waiting_for_you',
  mixed: 'waiting_for_you',
}

export function workState(
  state: string,
  context: { occupiesLane?: boolean; paused?: boolean } = {},
): WorkState {
  const own = RETAINED[state]
  if (context.occupiesLane) {
    return 'working'
  }

  return context.paused && own === 'queued' ? 'paused' : own
}

export function sessionAwareState(state: string, sessionState: string | null | undefined): string {
  return state === 'interrupted' && sessionState === 'resume_unavailable' ? sessionState : state
}

export function workPill(
  state: string,
  sessionState: string | null = null,
  context: { occupiesLane?: boolean; paused?: boolean } = {},
): { state: WorkState; label?: string } {
  const own = sessionAwareState(state, sessionState)

  return own === 'interrupted'
    ? { state: workState(own, context), label: 'Interrupted' }
    : { state: workState(own, context) }
}
