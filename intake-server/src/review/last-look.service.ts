import type { Pool, PoolClient } from 'pg'
import { outcomeOf, type Claim, type ClaimOutcome } from '#/execution/claims.service.ts'
import type { LastLooks } from '#/execution/effects/deleted-records.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { lastFoundDeleted, type SupportedState } from '#/execution/effects/effects-state.service.ts'
import { ownedRecords, withDeletions } from '#/execution/effects/state-rules.ts'

/** A claim's step as the last run of its source to look found its record. */
export type LastLook = (claim: Claim, state: SupportedState) => SupportedState

const sourceOf = ({ row }: Claim) => `${row.targetId}:${row.originalKey}`

/**
 * Reads what the runs of these claims' sources last found deleted. Records and a lot's round both
 * take a step from here, so a deletion only a later round found reads the same in each.
 */
export async function lastLook(
  client: Pool | PoolClient,
  claims: readonly Claim[],
): Promise<LastLook> {
  const deleted = new Map<string, LastLooks>()
  for (const claim of claims) {
    const source = sourceOf(claim)
    if (!deleted.has(source)) {
      const owned = claims
        .filter((other) => sourceOf(other) === source)
        .flatMap(({ plan, states }) => ownedRecords(plan, states))
      deleted.set(source, await lastFoundDeleted(client, claim.row, owned))
    }
  }
  return (claim, state) =>
    withDeletions(claim.plan, claim.states, state, deleted.get(sourceOf(claim))!)
}

/**
 * A round's steps as its own page shows them: what a step is on isn't deleted once it was moved
 * first, or is there again. What the round still sends goes by its own marks.
 */
export async function withoutMoved(
  client: Pool | PoolClient,
  plan: EffectsPlan,
  states: readonly SupportedState[],
): Promise<readonly SupportedState[]> {
  if (!states.some((state) => state.parentDeleted)) {
    return states
  }
  const source = { targetId: plan.targetId, originalKey: plan.originalSourceKey }
  const deleted = await lastFoundDeleted(client, source, ownedRecords(plan, states))
  return states.map((state) => {
    const { parentDeleted } = withDeletions(plan, states, state, deleted)
    return state.parentDeleted ? { ...state, parentDeleted } : state
  })
}

/** What a round did with a new record, `gone` when the record or what it is on was deleted. */
export function recordOutcome(state: SupportedState): ClaimOutcome {
  // TODO(#1654): a create settled as `own_record_missing` stays `gone` once its record is restored.
  const outcome = outcomeOf(state)
  const had = outcome === 'made' || outcome === 'kept'
  return had && (state.recordDeleted || state.parentDeleted) ? 'gone' : outcome
}
