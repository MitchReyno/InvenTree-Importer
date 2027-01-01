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

/** The steps that the operator answers for by leaving the order as it is. */
const OF_ORDER_LEFT: ReadonlySet<string> = new Set(['issue_order', 'complete_order'])

/** Whether the operator left the round's order as it was, and so has answered for a step of it. */
export function isLeftWithOrder(states: readonly Pick<SupportedState, 'conflict'>[], kind: string) {
  return OF_ORDER_LEFT.has(kind) && states.some(({ conflict }) => conflict === 'order_left_as_is')
}

/**
 * Whether a step is still to go on a record its own round made, which is there whatever happens to
 * its lots. An order the operator left as it was is to have no more done to it.
 */
export function goesOnMade(
  plan: EffectsPlan,
  states: readonly Pick<SupportedState, 'operationKey' | 'kind' | 'certainty' | 'conflict'>[],
  operationKey: string,
) {
  const step = plan.effects.find((effect) => effect.operationKey === operationKey)
  if (!step) {
    return false
  }
  if (isLeftWithOrder(states, step.kind)) {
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

/**
 * Where a lot that still wants a step stands. `open`: it can go into a round. `settled`: it is
 * excluded, or went into a later round that was approved without this. `held`: any other lot a
 * round has.
 */
export type StepLot = 'open' | 'held' | 'settled'

/** A step its round never made. */
export interface UnmadeStep {
  ruledOutBy: SupportedState['ruledOutBy']
  /** The lots that still want it (`wantedBy`), or null when nothing says which do. */
  lots: readonly StepLot[] | null
  /** It goes on a record this round made (`goesOnMade`). */
  onMade: boolean
}

/**
 * Whether nobody has anything left to do about a step no later round took up: no lot wants it any
 * more, it needed a record the operator kept, or every lot that wants it is settled. Anything else
 * still asks.
 */
export function nothingLeft({ ruledOutBy, lots, onMade }: UnmadeStep) {
  if (!lots || lots.includes('open')) {
    return false
  }
  // Keeping a record says at once that nothing which needs it is sent.
  if (!lots.length || ruledOutBy === 'kept_as_found') {
    return true
  }
  return !onMade && lots.every((lot) => lot === 'settled')
}
