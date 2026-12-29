import { IntakeRequestError } from '@invimport/contracts/client'
import {
  classifyFailure,
  failureMessage,
  leavesEarlierSendUnknown,
  outcomeUnknown,
} from '#/operator/command-failure'
import { startFreshRefusal } from './start-fresh'

/** What Processing's start, cancel and Start fresh refusals mean here. */
const REASONS: Record<string, string> = {
  subject_retired: 'A selected lot was split or merged. Choose its successor lots instead.',
  revision_conflict:
    'The batch changed since this page read it, so nothing was started. Check it, then try again.',
  stale_attempt:
    'The session changed since this page read it, so nothing was changed. Check it, then try again.',
  attempt_terminal: 'This session had already finished, so there was nothing to cancel.',
  // Given whenever nothing selected may start: every lot still waiting, or left out.
  match_waiting:
    'Nothing selected can start now, so nothing was started. Check what Match says for each lot.',
  media_not_ready:
    'Photos or documents for what you selected are still being prepared, so nothing was started. Try again once they finish.',
  media_input_capacity:
    'What you selected has more photos or documents than a session can take, so nothing was started.',
  processing_capacity: 'This batch already has as many sessions as it can, so nothing was started.',
  batch_archived: 'The batch is archived, so nothing was changed. Resume it first.',
}

/**
 * Why a Processing command was refused, or undefined when its outcome is unknown. `unanswered`: an
 * earlier send under the same key got no answer.
 */
export function processingCommandRefusal(
  failure: unknown,
  { startFresh = false, unanswered = false } = {},
) {
  const fresh = startFresh ? startFreshRefusal(failure) : undefined
  if (fresh) {
    return `Start fresh was refused: ${fresh}`
  }
  if (outcomeUnknown(failure, unanswered)) {
    return undefined
  }
  if (leavesEarlierSendUnknown(failure)) {
    return failureMessage(classifyFailure(failure))
  }

  return (
    (failure instanceof IntakeRequestError && REASONS[failure.code]) ||
    'The command was not accepted, so nothing was changed. Check the current status before trying again.'
  )
}
