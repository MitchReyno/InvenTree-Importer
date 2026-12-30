import type { Pool, PoolClient } from 'pg'
import { outcomeOf, type Claim, type ClaimOutcome } from '#/execution/claims.service.ts'
import type { DeletedRecords } from '#/execution/effects/deleted-records.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { lastFoundDeleted, type SupportedState } from '#/execution/effects/effects-state.service.ts'
import { withDeletions } from '#/execution/effects/state-rules.ts'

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
  const deleted = new Map<string, DeletedRecords>()
  for (const claim of claims) {
    const source = sourceOf(claim)
    if (!deleted.has(source)) {
      deleted.set(source, await lastFoundDeleted(client, claim.row))
    }
  }
  return (claim, state) =>
    isEffectsPlan(claim.plan)
      ? withDeletions(claim.plan, claim.states, state, deleted.get(sourceOf(claim))!)
      : state
}

/** What a round did with a new record, `gone` when the record or what it is on was deleted. */
export function recordOutcome(state: SupportedState): ClaimOutcome {
  // TODO(#1654): a create settled as `own_record_missing` stays `gone` once its record is restored.
  const outcome = outcomeOf(state)
  const had = outcome === 'made' || outcome === 'kept'
  return had && (state.recordDeleted || state.parentDeleted) ? 'gone' : outcome
}
