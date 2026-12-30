import { placeholderSku, type ManualIssueDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import {
  catalogueTarget,
  plannedReference,
  type CatalogueRef,
} from '#/execution/effects/catalogue-plan.ts'
import { logicalEffectKey, type CompanyBinding } from '#/execution/effects/effects-plan.ts'
import {
  existingPartChangeKey,
  supplierRef,
  type SupplierPartAddition,
} from '#/execution/effects/existing-part-changes.ts'
import { placeholderKey } from '#/execution/effects/purchase-order-plan.ts'
import type { OrderAsk, OrderInput, ReadPart, RequestedLot } from './order-facts.ts'
import { chosenPartGone, listed, quoted, refusal, unclearSupplierPart } from './order-messages.ts'
import { chooseSupplierPart, type AvailablePart } from './supplier-part-choice.ts'

function sameCompany(
  left: CatalogueRef,
  right: CatalogueRef,
  companies: readonly CompanyBinding[],
) {
  const [one, other] = [catalogueTarget(companies, left), catalogueTarget(companies, right)]
  return canonical(one) === canonical(other)
}

/** The supplier part this plan already makes for the lot's Part, from the order's supplier. */
function plannedPart(
  lot: RequestedLot,
  supplier: CatalogueRef,
  { parts, changes, companies }: Pick<OrderInput, 'parts' | 'changes' | 'companies'>,
): AvailablePart[] {
  const made = (operationKey: string, sku: string) => [
    { target: { operationKey }, sku, pack: '1', packaging: null },
  ]

  if (lot.part === null) {
    const spec = parts.find((part) => part.subjectId === lot.partSubjectId)?.spec.supplier
    const company = spec && plannedReference(spec.company)
    return spec && company && sameCompany(company, supplier, companies)
      ? made(logicalEffectKey(lot.partSubjectId, 'supplier'), spec.sku)
      : []
  }
  const added = changes.find(
    (change): change is SupplierPartAddition =>
      change.kind === 'add_supplier_part' &&
      change.part === lot.part &&
      sameCompany(supplierRef(change), supplier, companies),
  )
  return added ? made(existingPartChangeKey(added), added.sku) : []
}

/** Every supplier part a lot's line could be of: the one this plan makes, and those InvenTree has. */
export function availableParts(
  lot: RequestedLot,
  { spec }: Pick<OrderAsk, 'spec'>,
  read: Pick<ReadPart, 'supplierParts'> | undefined,
  input: Pick<OrderInput, 'parts' | 'changes' | 'companies'>,
): AvailablePart[] {
  const held = (read?.supplierParts ?? []).map(({ pk, ...row }) => ({ ...row, target: { pk } }))
  return [...plannedPart(lot, spec.supplier, input), ...held]
}

export interface ChosenPart extends AvailablePart {
  placeholder?: { new: { subjectId: string; sku: string } } | { existing: SupplierPartAddition }
}

/** A made-up supplier part, the same one for every lot of the Part and in every round. */
function placeholderFor(
  { part, partSubjectId }: RequestedLot,
  supplier: CatalogueRef,
  lots: readonly RequestedLot[],
): ChosenPart {
  const made = { pack: '1', packaging: null }
  if (part === null) {
    const sku = placeholderSku(sha256(partSubjectId).toString('hex'))
    const target = { operationKey: placeholderKey(partSubjectId) }
    return { ...made, sku, target, placeholder: { new: { subjectId: partSubjectId, sku } } }
  }
  const sku = placeholderSku(sha256(canonical(['part', part])).toString('hex'))
  // Lots with proposals of their own can choose one Part. The first's makes it for them all.
  const first = lots.find((lot) => lot.onOrder && lot.part === part)!
  const existing: SupplierPartAddition = {
    kind: 'add_supplier_part',
    partSubjectId: first.partSubjectId,
    part,
    supplier: 'pk' in supplier ? supplier.pk : supplier,
    sku,
    manufacturerPart: null,
    expected: { row: null },
  }
  const target = { operationKey: existingPartChangeKey(existing) }
  return { ...made, sku, target, placeholder: { existing } }
}

export type PartOutcome = { part: ChosenPart | null } | { issue: ManualIssueDto }

/** What a lot was bought as, null for one that gets no line, or why that isn't known. */
export function supplierPartOf(lot: RequestedLot, ask: OrderAsk, input: OrderInput): PartOutcome {
  const { spec, supplierLabel, missingSku } = ask
  const read = lot.part === null ? undefined : input.reading.parts[lot.part]
  const available = availableParts(lot, ask, read, input)
  const choice = chooseSupplierPart(input.numbers[lot.lotId]!, available)
  const from = quoted(supplierLabel)
  if (choice.kind === 'found') {
    return { part: choice.part }
  }
  if (choice.kind === 'unclear') {
    const held = available.map(({ sku }) => sku)
    return { issue: unclearSupplierPart(lot.lotId, choice.numbers, held, supplierLabel) }
  }
  if (choice.kind === 'gone') {
    return { issue: chosenPartGone(lot.lotId, choice.chosen, supplierLabel) }
  }
  const adds = choice.kind === 'missing' || missingSku === 'placeholder'
  if (adds && read && !read.purchaseable) {
    const text = `This lot’s Part isn’t purchaseable in InvenTree, which refuses a supplier part from ${from}. Mark the Part purchaseable there, then prepare again.`
    return { issue: refusal('part_not_purchaseable', text, lot.lotId) }
  }
  if (choice.kind === 'missing') {
    const text = `This lot’s part number is ${listed(choice.numbers)}, and its Part has none from ${from}. Add it to the Part in Records, or say there that the lot has no number.`
    return { issue: refusal('order_sku_required', text, lot.lotId) }
  }
  switch (missingSku) {
    case 'link':
      return { part: null }
    case 'placeholder':
      return { part: placeholderFor(lot, spec.supplier, input.request.lots) }
    case 'ask': {
      const text = `This lot has no part number from ${from}, which its order line needs. Add one in Records, or choose something else for such lots in Batch settings.`
      return { issue: refusal('order_sku_required', text, lot.lotId) }
    }
  }
}
