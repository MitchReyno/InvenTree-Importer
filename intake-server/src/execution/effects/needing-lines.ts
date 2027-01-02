import { isPlaceholderSku } from '@invimport/contracts'
import { logicalEffectKey, type EffectOperation, type EffectsPlan } from './effects-plan.ts'
import { isOrderStepKind } from './purchase-order-plan.ts'
import { datasheetStep, everyStep, fileExpectation } from './state-rules.ts'
import { isStockStepKind } from './stock-steps.ts'

/** The Part a step writes to, or its manufacturer part is of, by its PK or the create that makes it. */
function partOf(plan: EffectsPlan, effect: EffectOperation) {
  // An order line's `part` is a supplier part.
  if (isOrderStepKind(effect.kind)) {
    return null
  }
  const datasheet = datasheetStep(plan, effect)
  if (datasheet) {
    return datasheet.part ?? logicalEffectKey(datasheet.partSubjectId, 'create_part')
  }
  const file = fileExpectation(plan, effect)
  const create = plan.effects.find(
    ({ kind, operationKey }) =>
      kind === 'create_part' &&
      [effect.operationKey, ...effect.dependencies].includes(operationKey),
  )
  return file?.part ?? file?.partOperationKey ?? (effect.input.part || create?.operationKey)
}

/** Whether a step makes the batch's own supplier, which goes with every line, needed or not. */
export function isBatchSupplier(
  plan: Pick<EffectsPlan, 'companies'>,
  { kind, partSubjectId }: { kind: string; partSubjectId: string },
) {
  const supplier = plan.companies?.find((item) => item.draftId === partSubjectId)
  return kind === 'create_company' && !supplier?.onlyForParts
}

/**
 * The stock lines a step was planned for: its own, those it comes after, those that need the record
 * it makes, and those of the Part it, or a step that needs it, writes to. Issuing or completing an
 * order is for every lot on it, and a made-up supplier part for those bought as it. The batch's new
 * supplier goes with every line, needed or not. Only their lots can bring the step into a later
 * round.
 */
export function linesNeeding(plan: EffectsPlan, operationKey: string) {
  const step = plan.effects.find((effect) => effect.operationKey === operationKey)
  if (step && isStockStepKind(step.kind)) {
    return plan.operations.filter((line) => step.dependencies.includes(line.operationKey))
  }
  if (step && (step.kind === 'issue_order' || step.kind === 'complete_order')) {
    const onOrder = plan.purchaseOrder?.lots.map((lot) => lot.stockOperationKey)
    return plan.operations.filter((line) => onOrder?.includes(line.operationKey))
  }
  if (step && isPlaceholderSku(step.input.SKU ?? '')) {
    const boughtAsIt = (plan.purchaseOrder?.lots ?? [])
      .filter(
        ({ supplierPart: part }) =>
          part && 'operationKey' in part && part.operationKey === operationKey,
      )
      .map((lot) => lot.stockOperationKey)
    return plan.operations.filter((line) => boughtAsIt.includes(line.operationKey))
  }
  if (step && isBatchSupplier(plan, step)) {
    return plan.operations
  }
  const reached = new Set([operationKey])
  // Steps come after the ones they need, so one pass follows a whole chain.
  for (const { key, needs } of everyStep(plan)) {
    if (needs.some((need) => need && reached.has(need))) {
      reached.add(key)
    }
  }
  const parts = new Set(
    plan.effects.flatMap((effect) =>
      reached.has(effect.operationKey) && !isStockStepKind(effect.kind)
        ? (partOf(plan, effect) ?? [])
        : [],
    ),
  )
  return plan.operations.filter(
    (line) => reached.has(line.operationKey) || parts.has(line.part ?? line.partOperationKey ?? ''),
  )
}
