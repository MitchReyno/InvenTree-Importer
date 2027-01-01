import type { ManualRunDto } from '@invimport/contracts'
import { isWriterWait } from './runner/dispatch-wait.ts'

/** The run's latest dispatch, as the run reports it. */
export interface RunDispatch {
  /** `not_requested` when the run has no dispatch. */
  state: string
  safeCode: string | null
  /** A newer cancellation revoked it: queued, it never starts; running, it sends nothing more. */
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
 * The run's state as reported: the journal's, unless its latest dispatch says more. The journal
 * needs recovery from each send until its answer, so a running dispatch is asked first. A queued
 * check leaves its run needing checking, so the round can tell it from a start.
 */
export function reportedRunState(
  journal: ManualRunDto['state'],
  dispatch: RunDispatch,
): ManualRunDto['state'] {
  if (journal === 'settled_complete') {
    return journal
  }
  if (dispatch.revoked) {
    return 'stopping'
  }
  if (dispatch.state === 'running') {
    return 'running'
  }
  if (journal === 'recovery_required') {
    return journal
  }
  if (dispatch.state === 'queued') {
    return 'queued'
  }
  if (dispatch.state === 'interrupted') {
    return 'recovery_required'
  }
  return journal
}
