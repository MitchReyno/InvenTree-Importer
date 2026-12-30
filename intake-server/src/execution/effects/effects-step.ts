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
    // They change the order's status, so they have no record of their own (`applyOrderStep`).
    throw new Error('order_action_has_no_record')
  }
  return step.kind
}
