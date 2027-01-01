import { SessionHistoryAttempt, type SessionHistoryAttemptDto } from '../sessions.ts'
import { Type } from '@sinclair/typebox'
import { checkedArgument, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'
import { continuationFor } from './vectors/continuation.ts'

/** A running first attempt on the shared VM, which its job holds; `continued` gives another view. */
export function sessionAttempt(
  overrides: Partial<SessionHistoryAttemptDto> = {},
): SessionHistoryAttemptDto {
  checkedArgument('SessionHistoryAttempt', overrides)
  return checkedPart('SessionHistoryAttempt', SessionHistoryAttempt, {
    id: TEST_IDS.attempt,
    number: 1,
    state: 'running',
    session_state: 'running',
    queued_at: '2026-11-24T00:00:00.000Z',
    started_because: 'first',
    profile_id: 'shared-vm-agent/4',
    runs_on: 'agent_vm',
    selection: { provider: 'claude', authentication: 'subscription', model: 'claude-opus-5-5' },
    actual_model: 'claude-opus-5-5',
    web: { public_pages: true, prefer_datasheets: true },
    continuation: { action: 'running', needs: [] },
    ...overrides,
  })
}

/** The attempt with the continuation the server sends for it, from the shared vectors. */
const ContinuationView = Type.Object(
  {
    current: Type.Boolean(),
    paused: Type.Optional(Type.Boolean()),
    archived: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

export function continued(
  attempt: SessionHistoryAttemptDto,
  view: { current: boolean; paused?: boolean; archived?: boolean },
): SessionHistoryAttemptDto {
  // The given attempt first, so a bad state is named rather than looked up as a missing vector.
  checkedPart('SessionHistoryAttempt', SessionHistoryAttempt, attempt)
  checkedPart('ContinuationView', ContinuationView, view)
  return checkedPart('SessionHistoryAttempt', SessionHistoryAttempt, {
    ...attempt,
    continuation: continuationFor({
      session_state: attempt.session_state,
      attempt_state: attempt.state,
      ...view,
    }),
  })
}
