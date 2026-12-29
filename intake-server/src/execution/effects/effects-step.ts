import type { SupportedMutationKind } from '#/inventory/transport.ts'
import type { EffectOperation, EffectsStockOperation } from './effects-plan.ts'

export type EffectStep = EffectOperation | EffectsStockOperation

export function effectStepKey(step: EffectStep) {
  return step.operationKey
}

export function effectStepKind(step: EffectStep): SupportedMutationKind {
  if (!('kind' in step)) {
    return 'create_stock'
  }
  if (step.kind === 'issue_order' || step.kind === 'complete_order') {
    // `executeRun` refuses a plan with an order before any step of it.
    throw new Error('order_apply_unavailable')
  }
  return step.kind
}
