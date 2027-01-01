import type { EffectKind, EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { isOrderStepKind } from '#/execution/effects/purchase-order-plan.ts'

/**
 * The steps that make the record each kind goes on, when its own round does. A step that makes a
 * record of its own goes on none, though it may name others.
 */
const GOES_ON: Record<EffectKind, readonly EffectKind[]> = {
  parameter: ['create_part'],
  manufacturer: ['create_part'],
  supplier: ['create_part'],
  part_attachment: ['create_part'],
  part_image: ['create_part'],
  // A whole document goes beside the pages cut from it.
  manufacturer_datasheet: ['manufacturer', 'add_manufacturer_part', 'manufacturer_datasheet'],
  add_supplier_part: ['add_manufacturer_part'],
  create_category_link: ['create_category'],
  order_note: ['create_order'],
  issue_order: ['create_order'],
  complete_order: ['create_order'],
  // A lot's own, which it takes with it.
  create_order_line: [],
  link_stock_barcode: [],
  stock_tags: [],
  stock_note: [],
  stock_attachment: [],
  // On an existing Part.
  parameter_change: [],
  parameter_fill: [],
  datasheet_fill: [],
  add_manufacturer_part: [],
  create_part: [],
  create_location: [],
  create_company: [],
  create_manufacturer: [],
  create_category: [],
  create_template: [],
  create_order: [],
}

/** Whether a step goes on a record its own round made, which is there whatever happens to its lots. */
export function goesOnMade(
  plan: EffectsPlan,
  states: readonly Pick<SupportedState, 'operationKey' | 'kind' | 'certainty'>[],
  operationKey: string,
) {
  const step = plan.effects.find((effect) => effect.operationKey === operationKey)
  if (!step) {
    return false
  }
  const makers: readonly string[] = GOES_ON[step.kind]
  return states.some(
    (state) =>
      state.certainty === 'confirmed' &&
      makers.includes(state.kind) &&
      // A plan has one order, which its later steps reach only through others.
      (isOrderStepKind(step.kind) || step.dependencies.includes(state.operationKey)),
  )
}

/** A lot of the round that a step could be for, as the batch has it now. */
export interface StepLot {
  /** It was split or merged, so others may still want what it was for. */
  retired: boolean
  excluded: boolean
  /** A round has it, this one or a later one. */
  held: boolean
}

/** A step its round never made. */
export interface UnmadeStep {
  ruledOutBy: SupportedState['ruledOutBy']
  /** Every lot that could be who it was for. */
  lots: readonly StepLot[]
  /** It goes on a record this round made (`goesOnMade`). */
  onMade: boolean
}

/**
 * Whether nobody has anything left to do about a step no later round took up: it needed a record the
 * operator kept, or every lot it could be for is left out. Anything else still asks, since this
 * doesn't know which lot asked for a step or whether the change is still wanted.
 */
// TODO(#1505): a change that was cleared, or that a later round left out, still asks, and so does a
// step for a lot split or merged since, whatever became of the lots it went into.
export function nothingLeft({ ruledOutBy, lots, onMade }: UnmadeStep) {
  if (lots.some((lot) => lot.retired)) {
    return false
  }
  // Keeping a record says at once that nothing which needs it is sent.
  if (ruledOutBy === 'kept_as_found') {
    return lots.every((lot) => lot.excluded || lot.held)
  }
  return !onMade && lots.length > 0 && lots.every((lot) => lot.excluded && !lot.held)
}
