import { checkedArgument } from '../checked.ts'
import type { ProcessingStateDto } from '../../processing.ts'
import type { SessionStateDto } from '../../sessions.ts'
import type { SessionContinuationDto } from '../../session-continuation.ts'

/**
 * One job's view of one attempt, outside a lot group: the facts `decideContinuation`
 * (`intake-server/src/agents/session/continuation.service.ts`) reads when every gate is open, no Start
 * fresh refusal applies and `current` says whether the job still holds the attempt.
 */
export interface ContinuationVectorView {
  session_state: SessionStateDto | null
  attempt_state: ProcessingStateDto
  current: boolean
  paused: boolean
  archived: boolean
}

export interface ContinuationVector {
  view: ContinuationVectorView
  continuation: SessionContinuationDto
}

const view = (
  session_state: SessionStateDto | null,
  attempt_state: ProcessingStateDto,
  current: boolean,
  { paused = false, archived = false } = {},
): ContinuationVectorView => ({ session_state, attempt_state, current, paused, archived })

/**
 * What the server sends for each view the frontend's fixtures use. The intake server's
 * `continuation-vectors` unit test runs every row through `decideContinuation`, so a fixture that
 * reads a row agrees with the server. Add a row here when a fixture needs a view not listed.
 */
export const CONTINUATION_VECTORS: readonly ContinuationVector[] = [
  { view: view(null, 'queued', true), continuation: { action: 'none', needs: [] } },
  { view: view('queued', 'queued', true), continuation: { action: 'queued', needs: [] } },
  {
    view: view('queued', 'queued', true, { paused: true, archived: true }),
    continuation: { action: 'queued', needs: ['resume_agents', 'unarchive'] },
  },
  { view: view('running', 'running', true), continuation: { action: 'running', needs: [] } },
  {
    view: view('cancelling', 'cancelled', true),
    continuation: { action: 'running', needs: [] },
  },
  { view: view('running', 'failed', false), continuation: { action: 'replaced', needs: [] } },
  {
    view: view('waiting_input', 'waiting_for_user', true),
    continuation: { action: 'message', needs: [] },
  },
  {
    view: view('waiting_input', 'waiting_for_user', true, { paused: true }),
    continuation: { action: 'message', needs: ['resume_agents'] },
  },
  { view: view('finished', 'ready', true), continuation: { action: 'message', needs: [] } },
  { view: view('finished', 'superseded', true), continuation: { action: 'history', needs: [] } },
  {
    view: view('interrupted', 'interrupted', true),
    continuation: { action: 'message', needs: [] },
  },
  {
    view: view('interrupted', 'superseded', true),
    continuation: { action: 'history', needs: [] },
  },
  {
    view: view('interrupted', 'superseded', false),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('failed', 'failed', true),
    continuation: { action: 'fresh', needs: [], stopped: 'failed' },
  },
  {
    view: view('failed', 'failed', true, { archived: true }),
    continuation: { action: 'fresh', needs: ['unarchive'], stopped: 'failed' },
  },
  { view: view('failed', 'failed', false), continuation: { action: 'replaced', needs: [] } },
  { view: view('failed', 'running', false), continuation: { action: 'replaced', needs: [] } },
  { view: view('failed', 'superseded', false), continuation: { action: 'replaced', needs: [] } },
  {
    view: view('cancelled', 'cancelled', true),
    continuation: { action: 'fresh', needs: [], stopped: 'cancelled' },
  },
  {
    view: view('cancelled', 'cancelled', false),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('resume_unavailable', 'interrupted', true),
    continuation: { action: 'fresh', needs: [], stopped: 'resume_unavailable' },
  },
  {
    view: view('waiting_for_login', 'waiting_for_login', true),
    continuation: { action: 'fresh', needs: ['sign_in'], stopped: 'waiting_for_login' },
  },
  // Each unpaused view above, paused, as a fixture's Pause serves it.
  {
    view: view(null, 'queued', true, { paused: true }),
    continuation: { action: 'none', needs: [] },
  },
  {
    view: view('queued', 'queued', true, { paused: true }),
    continuation: { action: 'queued', needs: ['resume_agents'] },
  },
  {
    view: view('running', 'running', true, { paused: true }),
    continuation: { action: 'running', needs: [] },
  },
  {
    view: view('running', 'failed', false, { paused: true }),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('finished', 'ready', true, { paused: true }),
    continuation: { action: 'message', needs: ['resume_agents'] },
  },
  {
    view: view('finished', 'superseded', true, { paused: true }),
    continuation: { action: 'history', needs: [] },
  },
  {
    view: view('interrupted', 'interrupted', true, { paused: true }),
    continuation: { action: 'message', needs: ['resume_agents'] },
  },
  {
    view: view('interrupted', 'superseded', true, { paused: true }),
    continuation: { action: 'history', needs: [] },
  },
  {
    view: view('interrupted', 'superseded', false, { paused: true }),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('failed', 'failed', true, { paused: true }),
    continuation: { action: 'fresh', needs: [], stopped: 'failed' },
  },
  {
    view: view('failed', 'failed', false, { paused: true }),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('failed', 'running', false, { paused: true }),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('failed', 'superseded', false, { paused: true }),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('cancelled', 'cancelled', true, { paused: true }),
    continuation: { action: 'fresh', needs: [], stopped: 'cancelled' },
  },
  {
    view: view('cancelled', 'cancelled', false, { paused: true }),
    continuation: { action: 'replaced', needs: [] },
  },
  {
    view: view('resume_unavailable', 'interrupted', true, { paused: true }),
    continuation: { action: 'fresh', needs: [], stopped: 'resume_unavailable' },
  },
  {
    view: view('waiting_for_login', 'waiting_for_login', true, { paused: true }),
    continuation: { action: 'fresh', needs: ['sign_in'], stopped: 'waiting_for_login' },
  },
]

const VIEW_FIELDS = ['session_state', 'attempt_state', 'current', 'paused', 'archived'] as const

/** The listed continuation for `view`; a view with no row throws, naming this table. */
export function continuationFor(
  view: Pick<ContinuationVectorView, 'session_state' | 'attempt_state' | 'current'> &
    Partial<Pick<ContinuationVectorView, 'paused' | 'archived'>>,
): SessionContinuationDto {
  // A misspelt flag would read as absent and pick another row, so only the view's fields pass.
  checkedArgument('continuationFor', view)
  const stray = Object.keys(view).find((key) => !(VIEW_FIELDS as readonly string[]).includes(key))
  if (stray !== undefined) {
    throw new Error(`continuationFor refuses the built value: /${stray}`)
  }
  // Only an absent flag defaults; `null` or another value is refused.
  for (const field of ['paused', 'archived'] as const) {
    if (view[field] !== undefined && typeof view[field] !== 'boolean') {
      throw new Error(`continuationFor refuses the built value: /${field}`)
    }
  }
  const full: ContinuationVectorView = {
    session_state: view.session_state,
    attempt_state: view.attempt_state,
    current: view.current,
    paused: view.paused ?? false,
    archived: view.archived ?? false,
  }
  const row = CONTINUATION_VECTORS.find((vector) =>
    VIEW_FIELDS.every((field) => vector.view[field] === full[field]),
  )
  if (!row) {
    throw new Error(
      `no continuation vector for ${JSON.stringify(full)}: add a row to contracts/src/testing/vectors/continuation.ts`,
    )
  }
  return structuredClone(row.continuation)
}
