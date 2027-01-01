import type { Pool, PoolClient } from 'pg'
import { isEffectsPlan } from './effects/effects-plan.ts'
import { supportedStates, type SupportedState } from './effects/effects-state.service.ts'
import { decodeExecutablePlan, type ExecutablePlan } from './media-plan.ts'
import { selectRunAuthority } from './runs.repository.ts'
import { selectStockCreateEffects } from './stock-journal.repository.ts'
import { StoredDataDamaged } from '#/errors/stored-data-fault.ts'

/** What became of one approved stock line, and the item it made or was kept as. */
export interface StockOutcome {
  operationKey: string
  certainty: 'confirmed' | 'unknown' | 'none'
  remotePk: string | null
}

export const stockOf = (states: readonly SupportedState[]): StockOutcome[] =>
  states
    .filter((state) => state.kind === 'create_stock')
    .map((state) => ({
      operationKey: state.operationKey,
      certainty: state.certainty,
      remotePk: state.remotePks.length === 1 ? state.remotePks[0] : null,
    }))

/** The same for a plan from before effects plans, whose stock has its own journal. */
export async function journalledStock(
  client: Pool | PoolClient,
  runId: string,
  plan: ExecutablePlan,
): Promise<StockOutcome[]> {
  const effects = await selectStockCreateEffects(client, runId)
  return plan.operations.map((operation) => {
    const rows = effects.filter((value) => value.operation_key === operation.operationKey)
    const confirmed = rows.find((value) => value.certainty === 'confirmed')
    const certainty: 'confirmed' | 'unknown' | 'none' = rows.some(
      (value) => !value.certainty || value.certainty === 'unknown',
    )
      ? 'unknown'
      : confirmed
        ? 'confirmed'
        : 'none'
    return {
      operationKey: operation.operationKey,
      certainty,
      remotePk: confirmed?.remote_pk ?? rows.find((value) => value.remote_pk)?.remote_pk ?? null,
    }
  })
}

/**
 * What became of each stock line of a run, for a reader that only reports it: the run's deployment
 * and command aren't checked, so nothing may be sent on this alone.
 */
export async function approvedStock(client: PoolClient, runId: string) {
  const [row] = await selectRunAuthority(client, runId)
  if (!row) {
    throw new StoredDataDamaged('run_authority_missing')
  }
  const plan = decodeExecutablePlan(row.plan_bytes, row.plan_digest)
  return isEffectsPlan(plan)
    ? stockOf(await supportedStates(client, runId, plan))
    : journalledStock(client, runId, plan)
}
