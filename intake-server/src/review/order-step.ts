import { isPlaceholderSku } from '@invimport/contracts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { isOrderStepKind } from '#/execution/effects/purchase-order-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { StepLot } from './nothing-left.service.ts'

/**
 * Whether a step is one of a round's purchase order, or makes up a supplier part so that a lot can
 * go on it. These go by every lot they could be for, and not by which of them still wants it.
 */
// TODO(#1951): such a step can go on asking once it is done, or once no lot wants it.
export function isOfOrder(
  plan: EffectsPlan,
  { kind, operationKey }: Pick<SupportedState, 'kind' | 'operationKey'>,
) {
  const step = plan.effects.find((effect) => effect.operationKey === operationKey)
  return isOrderStepKind(kind) || isPlaceholderSku(step?.input.SKU ?? '')
}

/** The round's lots that Added names for such a step: its own, its Part's, or else all of them. */
export function lotsOfOrderStep(
  plan: EffectsPlan,
  operationKey: string,
  subjects: ReadonlyMap<string, string | null>,
) {
  const subject = plan.effects.find((effect) => effect.operationKey === operationKey)?.partSubjectId
  const lots = plan.operations.map((line) => line.operationKey)
  const own = lots.filter((lot) => lot === subject || subjects.get(lot) === subject)
  return own.length ? own : lots
}

/** A lot that such a step could be for, as the batch has it now. */
export interface OrderLot {
  /** It was split or merged, so others may still want what it was for. */
  retired: boolean
  excluded: boolean
  /** A round has it, this one or a later one. */
  held: boolean
}

/** Where each of these lots stands, or null when the step could be for none, so nothing says who. */
export function standsOnOrder(
  lots: readonly OrderLot[],
  ruledOutBy: SupportedState['ruledOutBy'],
): StepLot[] | null {
  // A step that needed a record the operator kept is over when it was for no lot, as for an excluded one.
  if (!lots.length && ruledOutBy !== 'kept_as_found') {
    return null
  }
  return lots.map(({ retired, excluded, held }) => {
    if (retired) {
      return 'open'
    }
    if (held) {
      return 'held'
    }
    return excluded ? 'settled' : 'open'
  })
}
