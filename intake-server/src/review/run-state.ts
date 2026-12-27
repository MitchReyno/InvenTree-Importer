import type { ManualRunDto } from '@invimport/contracts'
import { isWriterWait } from './runner/dispatch-wait.ts'

/** The run's latest dispatch, as the run reports it. */
export interface RunDispatch {
  /** `not_requested` when the run has no dispatch. */
  state: string
  safeCode: string | null
  /** Queued and revoked by a newer cancellation: it will never start. */
  revoked: boolean
}

/** The runner's reason for not starting a dispatch yet; a settled or revoked one has none. */
export function dispatchWaiting(dispatch: RunDispatch) {
  if (dispatch.revoked || dispatch.state !== 'queued' || !isWriterWait(dispatch.safeCode)) {
    return null
  }
  return dispatch.safeCode
}

/**
 * The run's state as reported: the journal's, unless its latest dispatch says more. A revoked
 * dispatch is stopping, a check on a run that needs checking included; any other check leaves
 * that run needing checking, so the round can tell the two apart.
 */
// TODO(#1482): a running import says it failed while one of its writes waits.
export function reportedRunState(
  journal: { state: ManualRunDto['state']; cancellationRequested: boolean },
  dispatch: RunDispatch,
): ManualRunDto['state'] {
  if (journal.state === 'settled_complete') {
    return journal.state
  }
  if (dispatch.revoked) {
    return 'stopping'
  }
  if (journal.state === 'recovery_required') {
    return journal.state
  }
  if (dispatch.state === 'running') {
    return journal.cancellationRequested ? 'stopping' : 'running'
  }
  if (dispatch.state === 'queued') {
    return 'queued'
  }
  if (dispatch.state === 'interrupted') {
    return 'recovery_required'
  }
  return journal.state
}
