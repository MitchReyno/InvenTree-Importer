import { partNumber } from '@invimport/contracts'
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

/** The first source that has any: what was confirmed, then what was read, then Research. */
function lotNumbers({ confirmed, read, researched }: LotNumbers) {
  return [confirmed, read, researched].find((numbers) => numbers.length > 0) ?? []
}

/** InvenTree can hold two that differ only in case or spaces, so an exact match decides then. */
function matching(numbers: readonly string[], available: readonly AvailablePart[]) {
  const wanted = new Set(numbers.map(partNumber))
  const alike = available.filter(({ sku }) => wanted.has(partNumber(sku)))
  const exact = alike.filter(({ sku }) => numbers.includes(sku))
  return alike.length > 1 && exact.length === 1 ? exact : alike
}

/** Which supplier part a lot was bought as, by its numbers and what its Part has or will have. */
export function chooseSupplierPart(
  given: LotNumbers,
  available: readonly AvailablePart[],
): SupplierPartChoice {
  const numbers = lotNumbers(given)
  if (!available.length) {
    return numbers.length ? { kind: 'missing', numbers } : { kind: 'none' }
  }
  const [part, ...more] = numbers.length ? matching(numbers, available) : available
  return part && !more.length ? { kind: 'found', part } : { kind: 'unclear', numbers }
}
