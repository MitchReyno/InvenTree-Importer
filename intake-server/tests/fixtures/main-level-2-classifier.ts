/**
 * How a level-2 browser build (as shipped on `origin/main` at a05034339) classifies a job's or
 * session's state: its shipped selectors, copied verbatim with their types reduced to strings
 * (`workSegments.ts`'s `RETAINED`, `workState`, `sessionAwareState` and `workPill`, then each
 * selector below, named by its file). Tests run it
 * on this server's level-2 responses to check what an open older tab shows.
 */
type WorkState =
  'queued' | 'working' | 'waiting_for_you' | 'done' | 'failed' | 'not_started' | 'paused'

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

// From `frontend/src/agents/session-list.ts` and `frontend/src/components/agents/AgentSessionCell.tsx`.

/** Session states stopped until the operator acts: a message resumes `interrupted`; the rest need a fresh conversation. */
export const NEEDS_RECOVERY = new Set([
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/** Whether a session's current attempt failed or stopped in a way that offers recovery. */
export function needsRecovery(session: { state: string; session_state: string | null }) {
  return NEEDS_RECOVERY.has(session.session_state ?? session.state)
}

export const ENDED = new Set(['ready', 'failed', 'cancelled', 'superseded', 'interrupted'])

// From `frontend/src/components/agents/AgentSessionTable.tsx`.

/** A session row's state word: its current attempt's own state, paused while its batch is. */
export function rowState(session: {
  state: string
  session_state: string | null
  paused?: boolean
}): WorkState {
  // An ended attempt's own state is the outcome, even while its worker still holds the slot.
  if (ENDED.has(session.state)) {
    return workState(session.state)
  }
  if (session.paused && session.session_state !== 'finished') {
    return 'paused'
  }
  return workState(session.session_state ?? session.state)
}

// From `frontend/src/processing/lot-steps.ts` (the Examine lead summary) and
// `frontend/src/components/processing/SessionRowItem.tsx` (a Processing session row, whose state
// is the session's own state).

export function leadState(lead: { state: string; session_state?: string | null }) {
  return workState(lead.session_state ?? lead.state)
}

export function sessionRowPill(sessionState: string) {
  return workPill(sessionState, null)
}

// From `frontend/src/components/agents/SessionFailureDetails.tsx`, `frontend/src/processing/source.ts`
// and `frontend/src/components/processing/ProcessingWorkspace.tsx`: whether the session page and
// drawer show it failed, whether Processing treats it as ended, and whether its card offers Start
// fresh.
export const FAILED_SESSION_STATES = new Set([
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])
export const ENDED_SESSIONS: ReadonlySet<string> = new Set([
  'cancelled',
  'cancelling',
  'failed',
  'resume_unavailable',
])
export const RECOVERABLE: ReadonlySet<string> = new Set([
  'cancelled',
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

// The header's work items (`/header-work`), from `frontend/src/header/workSegments.ts`: this
// level-2 build's `jobState` and the step mapping in its stage steps.

type HeaderItem = {
  kind: string
  state: string
  occupies_lane?: boolean
  parked?: true
  resume_unavailable?: true
  steps: { state: string }[]
}

export function jobState(item: HeaderItem): WorkState {
  // A parked job waits for Match or its group's continuation, not for the operator.
  if (item.kind === 'processing' && item.parked) {
    return 'queued'
  }
  // An interrupted session that can't resume has failed, as the counts read it.
  if (item.kind === 'processing' && item.resume_unavailable) {
    return 'failed'
  }

  return workState(item.state, { occupiesLane: item.kind === 'processing' && item.occupies_lane })
}

export function stepStates(item: HeaderItem) {
  return item.steps.map((step) =>
    workState(item.resume_unavailable && step.state === 'interrupted' ? 'failed' : step.state),
  )
}
