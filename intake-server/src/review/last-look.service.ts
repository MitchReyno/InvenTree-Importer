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

/** What the source of a round last found of each record its steps made or go on. */
export function roundLooks(
  client: Pool | PoolClient,
  plan: EffectsPlan,
  states: readonly SupportedState[],
): Promise<LastLooks> {
  const source = { targetId: plan.targetId, originalKey: plan.originalSourceKey }
  return lastFoundDeleted(client, source, ownedRecords(plan, states))
}

/**
 * A round's steps as its own page shows them: whether what each made, or was made on, is gone is
 * what its source last found, as Records says it. What the round still sends, and what it offers,
 * goes by its own marks.
 */
export function asLastFound(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  looks: LastLooks,
): SupportedState[] {
  return states.map((state) => {
    const found = withDeletions(plan, states, state, looks)
    const { recordDeleted } = found
    return state.certainty === 'confirmed' ? found : { ...state, recordDeleted }
  })
}

/** What a round did with a new record, `gone` when the record or what it is on was deleted. */
export function recordOutcome(state: SupportedState): ClaimOutcome {
  // TODO(#1654): a create settled as `own_record_missing` stays `gone` once its record is restored.
  const outcome = outcomeOf(state)
  const had = outcome === 'made' || outcome === 'kept'
  return had && (state.recordDeleted || state.parentDeleted) ? 'gone' : outcome
}
