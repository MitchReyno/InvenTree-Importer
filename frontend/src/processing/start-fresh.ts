import type { QueryClient } from '@tanstack/react-query'
import { IntakeRequestError } from '@invimport/contracts/client'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import {
  START_FRESH_REFUSAL_TEXT,
  START_FRESH_REFUSALS,
  type StartFreshEligibilityDto,
  type StartFreshRefusal,
} from '@invimport/contracts'

/** The server's words for each refusal, which the continuation advice uses too. */
const REASONS: Record<StartFreshRefusal, string> = START_FRESH_REFUSAL_TEXT

const REFUSALS = new Set<string>(START_FRESH_REFUSALS)

/** The command's own refusals of a read gone stale; the preflight can't report these. */
const STALE: Record<string, string> = {
  stale_attempt: 'The session changed since this page read it. Check it before starting again.',
  revision_conflict: 'The batch changed since this page read it. Check it before starting again.',
}

/** Why Start fresh is unavailable, or undefined when it would be accepted. */
export function startFreshReason(eligibility: StartFreshEligibilityDto | undefined) {
  if (!eligibility || eligibility.allowed) {
    return undefined
  }
  return REASONS[eligibility.reason]
}

/** The reason a Start fresh the server refused gives, when it is one of the preflight's. */
export function startFreshRefusal(failure: unknown) {
  if (!(failure instanceof IntakeRequestError)) {
    return undefined
  }
  if (REFUSALS.has(failure.code)) {
    return REASONS[failure.code as StartFreshRefusal]
  }
  return STALE[failure.code]
}

/**
 * Re-reads everything that says whether Start fresh would be accepted: every batch's Processing
 * read and session histories, and the session list. The tab that saved settings calls this at
 * once; others hear of the save on the live connection.
 */
// TODO(#1033): a read already out that never answered is reused, and may predate the save.
export function invalidateStartFreshReads(queryClient: QueryClient, scope: ServerScope) {
  void queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing') })
  void queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'agent-sessions') })
}
