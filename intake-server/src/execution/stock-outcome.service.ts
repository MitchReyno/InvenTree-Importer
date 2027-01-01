import type { PoolClient } from 'pg'
import { decodeEffectsPlan } from './effects/effects-plan.ts'
import { supportedStates, type SupportedState } from './effects/effects-state.service.ts'
import { selectRunAuthority } from './runs.repository.ts'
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

/**
 * What became of each stock line of a run, for a reader that only reports it: the run's deployment
 * and command aren't checked, so nothing may be sent on this alone.
 */
export async function approvedStock(client: PoolClient, runId: string) {
  const [row] = await selectRunAuthority(client, runId)
  if (!row) {
    throw new StoredDataDamaged('run_authority_missing')
  }
  const plan = decodeEffectsPlan(row.plan_bytes, row.plan_digest)
  return stockOf(await supportedStates(client, runId, plan))
}
