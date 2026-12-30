import { partNumber, type BoughtAsDto } from '@invimport/contracts'
import type { CatalogueTarget } from '#/execution/effects/catalogue-plan.ts'
import type { LotNumbers } from './order-facts.ts'

/** A supplier part a line could be of: one InvenTree has, or one the plan makes. */
export interface AvailablePart {
  target: CatalogueTarget
  sku: string
  pack: string
  packaging: string | null
}

export type SupplierPartChoice =
  | { kind: 'found'; part: AvailablePart }
  /** The lot has no number and its Part no supplier part, so the batch's setting decides. */
  | { kind: 'none' }
  /** The lot has these numbers, and its Part no supplier part from the supplier. */
  | { kind: 'missing'; numbers: string[] }
  | { kind: 'unclear'; numbers: string[] }
  /** The operator chose one that the Part doesn't have, and that nothing prepared adds. */
  | { kind: 'gone'; chosen: { pk: string } | { number: string } }

/** What was confirmed for the lot, or else what was read from it. */
export const ownNumbers = ({ confirmed, read }: Pick<LotNumbers, 'confirmed' | 'read'>) =>
  confirmed.length ? confirmed : read

/** InvenTree can hold two that differ only in case or spaces, so an exact match decides then. */
function matching(numbers: readonly string[], available: readonly AvailablePart[]) {
  const wanted = new Set(numbers.map(partNumber))
  const alike = available.filter(({ sku }) => wanted.has(partNumber(sku)))
  const exact = alike.filter(({ sku }) => numbers.includes(sku))
  return alike.length > 1 && exact.length === 1 ? exact : alike
}

/** What the operator chose from what the Part has or will have, if it is still there. */
function chosenPart(
  chosen: Exclude<BoughtAsDto, { no_number: true }>,
  available: readonly AvailablePart[],
): SupplierPartChoice {
  const alike =
    'pk' in chosen
      ? available.filter(({ target }) => 'pk' in target && target.pk === chosen.pk)
      : matching([chosen.number], available)
  return alike.length === 1 ? { kind: 'found', part: alike[0]! } : { kind: 'gone', chosen }
}

/**
 * Which supplier part a lot was bought as, by what the operator said, or else by its numbers and
 * what its Part has or will have. A choice that is gone is asked about, whatever else would match.
 */
export function chooseSupplierPart(
  given: LotNumbers,
  available: readonly AvailablePart[],
): SupplierPartChoice {
  const { chosen } = given
  if (chosen && !('no_number' in chosen)) {
    return chosenPart(chosen, available)
  }
  const numbers = chosen ? [] : ownNumbers(given)
  if (!available.length) {
    return numbers.length ? { kind: 'missing', numbers } : { kind: 'none' }
  }
  const [part, ...more] = numbers.length ? matching(numbers, available) : available
  return part && !more.length ? { kind: 'found', part } : { kind: 'unclear', numbers }
}
