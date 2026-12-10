import type {
  ProcessingStateDto,
  SessionContinuationDto,
  SessionStateDto,
} from '@invimport/contracts'

/**
 * The continuation the server sends for one job's session outside a lot group, as
 * `decideContinuation` (`intake-server/src/agents/session/continuation.ts`) works it out: a
 * session the job moved on from is replaced, a superseded current one is history, a committed
 * cancel is final before the sweep, then each state's action with the batch's steps in front.
 * Fixtures with groups, Match holds or a refused Start fresh set their continuation by hand.
 */
export function serverContinuation({
  sessionState,
  attemptState,
  current = true,
  paused = false,
  archived = false,
}: {
  sessionState: SessionStateDto | null | undefined
  attemptState: ProcessingStateDto
  current?: boolean
  paused?: boolean
  archived?: boolean
}): SessionContinuationDto {
  if (!sessionState) {
    return { action: 'none', needs: [] }
  }
  if (!current) {
    return { action: 'replaced', needs: [] }
  }
  if (attemptState === 'superseded') {
    return { action: 'history', needs: [] }
  }
  const inFlight = sessionState === 'running' || sessionState === 'cancelling'
  const state = attemptState === 'cancelled' && !inFlight ? 'cancelled' : sessionState
  const action = BY_STATE[state]
  const needs: SessionContinuationDto['needs'] = []
  const waits = action === 'message' || action === 'queued'
  if (waits && paused) {
    needs.push('resume_agents')
  }
  if ((waits || action === 'fresh') && archived) {
    needs.push('unarchive')
  }
  if (state === 'waiting_for_login') {
    needs.push('sign_in')
  }
  const stopped = STOPPED[state]
  return { action, needs, ...(stopped ? { stopped } : {}) }
}

const BY_STATE: Record<SessionStateDto, SessionContinuationDto['action']> = {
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
  waiting_for_login: 'fresh',
}

const STOPPED: Partial<Record<SessionStateDto, SessionContinuationDto['stopped']>> = {
  failed: 'failed',
  resume_unavailable: 'resume_unavailable',
  cancelled: 'cancelled',
  waiting_for_login: 'waiting_for_login',
}

/**
 * A lot group's session from a lot's view when Match holds every lot: no lot's send reaches it,
 * so nothing a lot sends continues it until Match clears one (`throughPeer` in `continuation.ts`).
 */
export const ALL_HELD: SessionContinuationDto = {
  action: 'none',
  needs: [],
  lot: { standing: 'held', via: null },
  waits_for: ['match'],
}
