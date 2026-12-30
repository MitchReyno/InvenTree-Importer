import type { PoolClient } from 'pg'
import type { ManualOrderPlanDto, RoundOrderDto } from '@invimport/contracts'
import { outcomeOf } from '#/execution/claims.service.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { orderLastRead } from '#/execution/effects/order-last-read.service.ts'
import { orderCreateKey } from '#/execution/effects/order-steps.ts'
import { shortened } from '#/review/catalogue-material.ts'

const NUMBER_MAX_CHARACTERS = 256

/** The round's order and what the round last read of it, or nothing for a round without one. */
export async function roundOrder(
  client: PoolClient,
  run: { runId: string; plan: EffectsPlan; states: readonly SupportedState[] },
  /** What the operator approved, which names an order InvenTree already had. */
  approved: ManualOrderPlanDto | undefined,
): Promise<RoundOrderDto | undefined> {
  const { purchaseOrder } = run.plan
  if (!purchaseOrder) {
    return undefined
  }
  const createKey = orderCreateKey(run.plan)
  const create = run.states.find(({ operationKey }) => operationKey === createKey)
  const pk = purchaseOrder.prior?.pk ?? create?.remotePks[0] ?? null
  const { read, number } = pk
    ? await orderLastRead(client, run.runId, pk)
    : { read: null, number: null }
  const named = number ?? (approved?.existing?.pk === pk ? approved?.existing?.label : null)
  return {
    draft_id: purchaseOrder.draftId,
    pk,
    number: named ? shortened(named, NUMBER_MAX_CHARACTERS) : null,
    ...(create ? { made: outcomeOf(create) } : {}),
    last_read: read,
  }
}
