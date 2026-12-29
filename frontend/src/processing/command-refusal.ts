import { IntakeRequestError } from '@invimport/contracts/client'
import { isRefused, leavesEarlierSendUnknown } from '#/operator/command-failure'
import { startFreshRefusal } from './start-fresh'

/** What Processing's start, cancel and Start fresh refusals mean here. */
const REASONS: Record<string, string> = {
  subject_retired: 'A selected lot was split or merged. Choose its successor lots instead.',
  revision_conflict:
    'The batch changed since this page read it, so nothing was started. Check it, then try again.',
  stale_attempt:
    'The session changed since this page read it, so nothing was changed. Check it, then try again.',
  attempt_terminal: 'This session had already finished, so there was nothing to cancel.',
  match_waiting: 'A selected lot still waits for Match, so nothing was started.',
  batch_archived: 'The batch is archived, so nothing was changed. Resume it first.',
}

/** Why a Processing command was refused, or undefined when its outcome is unknown. */
export function processingCommandRefusal(failure: unknown, { startFresh = false } = {}) {
  const fresh = startFresh ? startFreshRefusal(failure) : undefined
  if (fresh) {
    return `Start fresh was refused: ${fresh}`
  }
  // A start keeps its key, so an earlier send of it may have been saved.
  if (!isRefused(failure) || leavesEarlierSendUnknown(failure)) {
    return undefined
  }

  return (
    (failure instanceof IntakeRequestError && REASONS[failure.code]) ||
    'The command was not accepted, so nothing was changed. Check the current status before trying again.'
  )
}
