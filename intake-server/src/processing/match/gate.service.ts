import type { PoolClient } from 'pg'
import type { MatchBindingDto, SealedMatchDto } from '@invimport/contracts'
import type { MatchStage } from '#/processing/match-outcome.ts'
import {
  bindingContinues,
  currentMatchItemPending,
  effectiveMatch,
  identityWorkPending,
  notesCurrent,
  reliesOnMovedOutcome,
} from './modes.service.ts'
import { pinnedIdentityCurrent } from '#/processing/stable-identity.service.ts'
import { identityHoldsStages } from '#/processing/field-questions.service.ts'
import {
  currentBinding,
  currentOutcome,
  decodeIdentity,
  outcomePinned,
  readMatch,
  sameBinding,
  searchPending,
} from './state.service.ts'

/** Why Match holds a lot's stage, or that it allows it. */
export type MatchGate =
  | {
      allowed: true
      outcome?: Awaited<ReturnType<typeof currentOutcome>>
      /** The lot's Capture binding, which Match's state was settled for. */
      binding?: MatchBindingDto
    }
  | {
      allowed: false
      reason:
        | 'searching'
        | 'held'
        | 'skipped'
        | 'outcome_changed'
        | 'binding_changed'
        | 'identity_changed'
    }

/**
 * Whether Match lets a lot's stage start or resume now: no search is pending, the stage isn't
 * held, Capture still binds the lot as Match last saw it, the lot has an outcome that runs the
 * stage, and, for sealed work, it was sealed under that outcome and binding. A changed binding
 * waits for the search the Match sweep requests for it. Work sealed without a Match outcome never
 * starts; a lot Match has never seen is allowed only for a `/6` input's work, which seals no Match
 * state. A doubtful MPN or manufacturer whose outcome is held holds full work too, with the
 * settings as they are now. A read only; claim, resume, Start and replacement each check it in
 * their own transaction.
 */
export async function matchGate(
  client: PoolClient,
  lotId: string,
  stage: MatchStage,
  /** What queued or retained work was sealed with; a `/6` input seals none. */
  sealedMatch?: SealedMatchDto,
  /**
   * The attempt and lineage, when the gate checks work that may have run: its mode is the one it
   * last acknowledged, and a `match` item waiting to be delivered can end its wait.
   */
  work?: { attemptId: string; lineageId: string },
): Promise<MatchGate> {
  const sealed = work
    ? await effectiveMatch(client, work.attemptId, sealedMatch, lotId)
    : sealedMatch
  const row = await readMatch(client, lotId)
  // Work sealed without a Match outcome (queued before Match saw the lot) never starts as it is:
  // Check again searches the lot and queues it afresh.
  const unsealed = sealed !== undefined && !sealed.outcome
  if (!row) {
    return unsealed ? { allowed: false, reason: 'held' } : { allowed: true }
  }
  if (unsealed) {
    return { allowed: false, reason: 'outcome_changed' }
  }
  if (searchPending(row)) {
    return { allowed: false, reason: 'searching' }
  }
  if (row.waits.includes(stage) || row.state === 'question' || row.state === 'held') {
    return { allowed: false, reason: 'held' }
  }
  // Research's amendment or match note waits for the writer loop, and its search after that.
  if (await identityWorkPending(client, lotId)) {
    return { allowed: false, reason: 'searching' }
  }
  // Research's proposals merged into the lot's identity, or whose notes gave Match keys, are
  // current, or its outcome rests on stale ones.
  const identity = decodeIdentity(row)
  const research = [...(identity.amendments ?? []), ...(identity.notes ?? [])]
  if (
    research.length &&
    (!(await pinnedIdentityCurrent(client, research)) ||
      // Amendments only: a noted research/1 that found a candidate moves the outcome it was
      // published under, which mustn't hold the decision that answers it.
      (await reliesOnMovedOutcome(client, identity.amendments ?? [])))
  ) {
    return { allowed: false, reason: 'held' }
  }
  const binding = await currentBinding(client, lotId)
  if (!sameBinding(binding, row.binding)) {
    return { allowed: false, reason: 'binding_changed' }
  }
  const outcome = await currentOutcome(client, row)
  if (!outcome) {
    return { allowed: false, reason: 'held' }
  }
  // The outcome must have been decided for the lot's identity and key set now; one decided for
  // another waits for the fresh search that identity's change requested.
  if (!(await outcomePinned(client, row, outcome))) {
    return { allowed: false, reason: 'identity_changed' }
  }
  // A note from another identity or binding gave keys the outcome may rest on.
  if (!(await notesCurrent(client, row, identity.notes ?? [], { basis: outcome.outcome.basis }))) {
    return { allowed: false, reason: 'identity_changed' }
  }
  if (outcome.outcome[stage].mode === 'skipped') {
    return { allowed: false, reason: 'skipped' }
  }
  if (outcome.outcome[stage].mode === 'waiting') {
    return { allowed: false, reason: 'held' }
  }
  // A doubtful MPN or manufacturer holds full work; identify-mode Research is how it is settled.
  const identifying = stage === 'research' && outcome.outcome.research.mode === 'identify'
  if (!identifying && (await identityHoldsStages(client, lotId))) {
    return { allowed: false, reason: 'held' }
  }
  // Work under an earlier outcome waits, unless its `match` item for this one is still to be
  // delivered: the resume gives it, and the mode applies when the session acknowledges it.
  const behind =
    sealed !== undefined &&
    (sealed.outcome?.revision !== outcome.outcome.revision || !sameBinding(sealed.binding, binding))
  if (!behind) {
    return { allowed: true, outcome, binding }
  }
  const delivering = work && (await currentMatchItemPending(client, work.lineageId, lotId))
  if (!delivering) {
    return {
      allowed: false,
      reason:
        sealed.outcome?.revision !== outcome.outcome.revision
          ? 'outcome_changed'
          : 'binding_changed',
    }
  }
  // The item's mode applies under a binding Match's own decision may have given the lot.
  if (!bindingContinues(sealed.binding, binding, outcome.outcome.basis)) {
    return { allowed: false, reason: 'binding_changed' }
  }
  return { allowed: true, outcome, binding }
}
