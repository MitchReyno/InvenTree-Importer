import { isPlaceholderSku, type BoughtAsDto, type LotBoughtAsDto } from '@invimport/contracts'
import type { SupplierPartAddition } from '#/execution/effects/existing-part-changes.ts'
import type { HeldSupplierPart } from '#/inventory/order-reads.ts'
import { availableParts } from './lot-supplier-part.ts'
import type { LotNumbers, OrderAsk, OrderInput, RequestedLot } from './order-facts.ts'
import { boughtAsBasis } from './order-numbers.ts'
import { chooseSupplierPart, type AvailablePart } from './supplier-part-choice.ts'

/** Numbers confirmed for a Part InvenTree has, which are added only while it has none there. */
function additions(
  { part, partSubjectId }: RequestedLot,
  { spec, supplierPk }: OrderAsk,
  confirmed: readonly string[],
): SupplierPartAddition[] {
  const supplier = 'draftId' in spec.supplier && supplierPk === null ? spec.supplier : supplierPk!
  return part === null
    ? []
    : confirmed.map((sku) => ({
        kind: 'add_supplier_part',
        partSubjectId,
        part,
        supplier,
        sku,
        manufacturerPart: null,
        expected: { row: null },
      }))
}

const choiceOf = ({ target, sku }: AvailablePart): BoughtAsDto =>
  'pk' in target ? { pk: target.pk } : { number: sku }

/** What a preparation of the lot would ask of the order, and what others of its Part would add. */
export interface AskedLot extends Pick<OrderInput, 'parts' | 'companies'> {
  ask: OrderAsk
  lot: RequestedLot
  numbers: LotNumbers
  /** What other lots of its Part add to it from the order's supplier. */
  others: string[]
}

/** The supplier parts InvenTree has for the lot's Part, and whether it takes more. */
export interface HeldParts {
  purchaseable: boolean
  supplierParts: HeldSupplierPart[]
}

/**
 * What the lot goes on the order as, given its Part's supplier parts, decided as a preparation of
 * every lot of the Part does.
 */
export function lotBoughtAs(
  { ask, lot, numbers, others, parts, companies }: AskedLot,
  { purchaseable, supplierParts }: HeldParts,
): LotBoughtAsDto {
  const isNew = parts.some(({ subjectId }) => subjectId === lot.partSubjectId)
  const adds = !isNew && !supplierParts.length
  const fromOthers = adds && !numbers.confirmed.length ? others : []
  const changes = adds ? additions(lot, ask, [...numbers.confirmed, ...fromOthers]) : []
  // A preparation refuses two numbers for one Part and supplier, so each is asked about alone.
  const available = (changes.length ? changes : [undefined]).flatMap((change) =>
    availableParts(
      lot,
      ask,
      { supplierParts },
      { parts, companies, changes: change ? [change] : [] },
    ),
  )
  const decided = chooseSupplierPart(numbers, available)
  return {
    state: 'read',
    supplier_name: ask.supplierLabel,
    basis: boughtAsBasis(lot, parts, numbers, ask),
    options: available.map((part) => ({
      choice: choiceOf(part),
      number: part.sku,
      pack_size: part.pack,
      placeholder: isPlaceholderSku(part.sku),
      from_other_lot: fromOthers.includes(part.sku),
    })),
    purchaseable,
    outcome: decided.kind,
    found: decided.kind === 'found' ? choiceOf(decided.part) : null,
    chosen: numbers.chosen ?? null,
  }
}
