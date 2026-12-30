import { isPlaceholderSku, type BoughtAsDto, type LotBoughtAsDto } from '@invimport/contracts'
import type { SupplierPartAddition } from '#/execution/effects/existing-part-changes.ts'
import { availableParts, decideSupplierPart } from './lot-supplier-part.ts'
import type { LotNumbers, OrderAsk, OrderInput, ReadPart, RequestedLot } from './order-facts.ts'
import { boughtAsBasis } from './order-numbers.ts'
import type { AvailablePart } from './supplier-part-choice.ts'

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
  /** What other lots of its Part will add to it from the order's supplier. */
  others: string[]
}

/** What InvenTree has for the lot's Part, from the order's supplier. */
export type HeldParts = Pick<ReadPart, 'purchaseable' | 'supplierParts'>

/**
 * What the lot goes on the order as, given its Part's supplier parts, decided as a preparation of
 * every lot of the Part does.
 */
export function lotBoughtAs(
  { ask, lot, numbers, others, parts, companies }: AskedLot,
  held: HeldParts,
): LotBoughtAsDto {
  // The number a new Part came with isn't added again once the Part is made.
  const isNew = parts.some(({ subjectId }) => subjectId === lot.partSubjectId)
  const own = isNew ? [] : numbers.confirmed
  // InvenTree takes none for a Part it doesn't buy, so there the other lots are refused.
  const fromOthers = own.length || !held.purchaseable ? [] : others
  const changes = held.supplierParts.length ? [] : additions(lot, ask, [...own, ...fromOthers])
  // A preparation refuses two numbers for one Part and supplier, so each is asked about alone.
  const available = (changes.length ? changes : [undefined]).flatMap((change) =>
    availableParts(lot, ask, held, { parts, companies, changes: change ? [change] : [] }),
  )
  const decided = decideSupplierPart(numbers, available, held, ask.missingSku)
  return {
    state: 'read',
    supplier_name: ask.supplierLabel,
    basis: boughtAsBasis(lot, parts, numbers, ask),
    options: available.map((part) => ({
      choice: choiceOf(part),
      number: part.sku,
      pack_size: part.pack,
      placeholder: isPlaceholderSku(part.sku),
      from_other_lot: !('pk' in part.target) && fromOthers.includes(part.sku),
    })),
    outcome: decided.kind,
    found: decided.kind === 'found' ? choiceOf(decided.part) : null,
    chosen: numbers.chosen ?? null,
  }
}
