import { IntakeRequestError } from '@invimport/contracts/client'
import {
  classifyFailure,
  failureMessage,
  leavesEarlierSendUnknown,
  outcomeUnknown,
  refusedForDamage,
} from '#/operator/command-failure'
import { startFreshRefusal } from './start-fresh'

/**
 * What Processing's start, cancel and Start fresh refusals mean here. Each must be true for every
 * state the server gives its code for.
 */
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
    'A photo or document for a selected lot isn’t ready, so nothing was started. Wait for it if it is still being prepared; replace or unlink it in Capture if it couldn’t be read.',
  media_input_capacity:
    'What you selected has more photos, documents or notes than one session can take, so nothing was started.',
  processing_capacity:
    'That would be more work than one batch can hold, so nothing was started. Choose fewer lots.',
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
  if (leavesEarlierSendUnknown(failure) || refusedForDamage(failure)) {
    return failureMessage(classifyFailure(failure))
  }

  return (
    (failure instanceof IntakeRequestError && REASONS[failure.code]) ||
    'The command was not accepted, so nothing was changed. Check the current status before trying again.'
  )
}
