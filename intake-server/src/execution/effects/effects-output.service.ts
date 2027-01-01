import type { Pool, PoolClient } from 'pg'
import type { EffectsPlan, EffectsStockOperation } from './effects-plan.ts'
import { supportedStates } from './effects-state.service.ts'

/** A stock line whose Part and location are both known. */
export type ResolvedStock = Omit<EffectsStockOperation, 'part' | 'locationOperationKey'> & {
  part: string
}

/** Part and new-location outputs resolve only from a usable confirmed single-PK create. */
export async function resolvedStockOperation(
  client: Pool | PoolClient,
  runId: string,
  plan: EffectsPlan,
  { locationOperationKey: locationKey, ...operation }: EffectsStockOperation,
): Promise<ResolvedStock> {
  if (operation.part !== null && !locationKey) {
    return { ...operation, part: operation.part }
  }
  const states = await supportedStates(client, runId, plan)

  const output = (key: string | null, usable: boolean) => {
    const state = states.find((item) => item.operationKey === key)
    const inspectedBad =
      usable &&
      (state?.verification === 'missing_or_changed' || state?.verification === 'unavailable')
    return state?.certainty === 'confirmed' && !inspectedBad && state.remotePks.length === 1
      ? state.remotePks[0]
      : null
  }

  const part = operation.part ?? output(operation.partOperationKey, false)
  if (!part) {
    throw new Error('part_output_unavailable')
  }
  const location = locationKey ? output(locationKey, true) : operation.location
  if (locationKey && !location) {
    throw new Error('location_output_unavailable')
  }
  return { ...operation, part, location }
}
