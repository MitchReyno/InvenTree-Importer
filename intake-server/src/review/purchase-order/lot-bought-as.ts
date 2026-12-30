import { isPlaceholderSku, type BoughtAsDto, type LotBoughtAsDto } from '@invimport/contracts'
import type { SupplierPartAddition } from '#/execution/effects/existing-part-changes.ts'
import type { HeldSupplierPart } from '#/inventory/order-reads.ts'
import { availableParts } from './lot-supplier-part.ts'
import type { LotNumbers, OrderAsk, OrderInput, RequestedLot } from './order-facts.ts'
import { boughtAsBasis } from './order-numbers.ts'
import { chooseSupplierPart, type AvailablePart } from './supplier-part-choice.ts'

/** The number confirmed for a Part InvenTree has, which is added only while it has none there. */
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

/** What a preparation of one lot alone would ask of the order. */
export interface AskedLot extends Pick<OrderInput, 'parts' | 'companies'> {
  ask: OrderAsk
  lot: RequestedLot
  numbers: LotNumbers
}

/** What the lot goes on the order as, given its Part's supplier parts, decided as preparation does. */
export function lotBoughtAs(
  { ask, lot, numbers, parts, companies }: AskedLot,
  supplierParts: HeldSupplierPart[],
): LotBoughtAsDto {
  const isNew = parts.some(({ subjectId }) => subjectId === lot.partSubjectId)
  const changes = isNew || supplierParts.length ? [] : additions(lot, ask, numbers.confirmed)
  const available = availableParts(lot, ask, { supplierParts }, { parts, changes, companies })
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
    })),
    outcome: decided.kind,
    found: decided.kind === 'found' ? choiceOf(decided.part) : null,
    chosen: numbers.chosen ?? null,
  }
}
