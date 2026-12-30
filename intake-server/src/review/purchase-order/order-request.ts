import {
  batchSupplierDraftId,
  supplierDraft,
  type CaptureSnapshotDto,
  type ManualEffectDto,
  type ManualIssueDto,
} from '@invimport/contracts'
import type { CaptureReviewContext } from '#/capture/review-context.service.ts'
import { catalogueTarget, type CatalogueRef } from '#/execution/effects/catalogue-plan.ts'
import type { CompanyBinding, PartBinding } from '#/execution/effects/effects-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import {
  ORDER_DESCRIPTION_MAX_CHARACTERS,
  isOrderDescription,
  orderLineKey,
} from '#/inventory/order-requests.ts'
import { noteWouldChange } from '#/inventory/note-html.ts'
import { storedText } from '#/inventory/stored-text.ts'
import { ancestorLotIds } from '#/review/model.ts'
import { resolvedPartPk, resolvedTarget } from '#/review/resolved-target.ts'
import type { OrderAsk, OrderInput, OtherLot, RequestedLot } from './order-facts.ts'
import { refusal } from './order-messages.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/** An order's description when its batch's title is one InvenTree would refuse. */
const PLAIN_DESCRIPTION = 'Bench Intake'

interface BatchSupplier {
  ref: CatalogueRef
  label: string
  pk: string | null
}

/** The supplier the batch's settings choose, or null for none. */
function batchSupplier(
  snapshot: CaptureSnapshotDto,
  companies: readonly CompanyBinding[],
): BatchSupplier | null {
  const intent = snapshot.settings_intent?.value
  const draftId = batchSupplierDraftId(intent)
  if (draftId !== null) {
    const ref = { draftId }
    const target = catalogueTarget(companies, ref)
    const label = supplierDraft(snapshot, draftId)!.value.name
    return { ref, label, pk: 'pk' in target ? target.pk : null }
  }
  const { absent, selection } = intent?.supplier ?? { absent: true }
  if (absent || selection?.mode !== 'existing') {
    return null
  }
  const { pk, observation_id: observationId } = selection.reference
  const observation = snapshot.observations.find(({ id }) => id === observationId)
  return { ref: { pk }, label: observation?.label ?? `Company ${pk}`, pk }
}

/** `Bench Intake: ` and the batch's title, as long as InvenTree keeps. */
export function orderDescription(title: string) {
  const whole = [...`${PLAIN_DESCRIPTION}: ${storedText(title)}`]
  const cut = storedText(whole.slice(0, ORDER_DESCRIPTION_MAX_CHARACTERS).join(''))
  return isOrderDescription(cut) ? cut : PLAIN_DESCRIPTION
}

/** The order the batch's settings ask for, null while they don't, or why it can't be made. */
export function askedOrder(
  snapshot: CaptureSnapshotDto,
  companies: readonly CompanyBinding[],
): Omit<OrderAsk, 'prior'> | ManualIssueDto | null {
  const { purchase_order: setting, order } = snapshot.settings_intent?.value ?? {}
  if (!setting?.enabled) {
    return null
  }
  const supplier = batchSupplier(snapshot, companies)
  if (!supplier) {
    return refusal(
      'order_supplier_missing',
      'A purchase order needs a supplier. Choose the batch’s supplier in Batch settings, or turn the order off there.',
    )
  }
  const currency = snapshot.stock?.defaults.currency
  const reference = order?.reference.mode === 'manual' ? order.reference.value : ''
  const note = snapshot.setting_notes.find(({ scope }) => scope === 'order')?.text ?? ''
  return {
    draftId: setting.draft_id,
    spec: {
      supplier: supplier.ref,
      number: storedText(reference) || null,
      date: order?.purchase_date.mode === 'manual' ? order.purchase_date.value : null,
    },
    supplierLabel: supplier.label,
    supplierPk: supplier.pk,
    description: orderDescription(snapshot.title),
    currency: currency?.mode === 'set' ? currency.value : null,
    note: storedText(note, true) || null,
    receiving: setting.receiving,
    missingSku: setting.missing_sku,
  }
}

/** What InvenTree would change in the note of an order not made yet. */
export function orderNoteIssues({ note }: Pick<OrderAsk, 'note'>) {
  return noteWouldChange(note ?? '')
    ? [
        refusal(
          'stock_text_unsupported',
          'InvenTree would remove the word “expression” and the bracket after it from the order notes. Put another word or character between them, in Batch settings.',
        ),
      ]
    : []
}

/** Whether the lot was bought from the order's supplier, or null while its own is unknown. */
function boughtOnOrder(snapshot: CaptureSnapshotDto, lotId: string, supplierPk: string | null) {
  const own = snapshot.context.find(({ subject_id: subject }) => subject === lotId)?.value.supplier
  switch (own?.mode) {
    case undefined:
    case 'inherit':
      return true
    case 'set':
      return own.value.pk === supplierPk
    case 'clear':
      return false
    case 'unknown':
    case 'unset':
      return null
  }
}

interface OrderLotFacts {
  snapshot: CaptureSnapshotDto
  context: CaptureReviewContext
  /** Null when no order is asked for, which puts no lot on one. */
  ask: Pick<OrderAsk, 'supplierPk'> | null
}

const lineKeyOf = ({ source_id: sourceId }: CaptureSnapshotDto, lot: Lot) =>
  orderLineKey(contributionBarcode(sourceId, lot.contribution_key))

/** The round's lots, in the plan's order. */
export function requestedLots(
  { snapshot, context, ask }: OrderLotFacts,
  effects: readonly ManualEffectDto[],
  parts: readonly PartBinding[],
): RequestedLot[] {
  const byId = new Map(snapshot.lots.map((lot) => [lot.id, lot]))
  return effects.map((effect) => {
    const lot = byId.get(effect.lot_id)!
    return {
      lotId: lot.id,
      label: lot.label,
      onOrder: ask !== null && boughtOnOrder(snapshot, lot.id, ask.supplierPk) === true,
      part: resolvedPartPk(resolvedTarget(effect, parts)),
      partSubjectId: lot.part_subject_id!,
      key: lineKeyOf(snapshot, lot),
      earlierKeys: ancestorLotIds(context, lot.id).flatMap((id) => {
        const earlier = byId.get(id)
        return earlier ? [lineKeyOf(snapshot, earlier)] : []
      }),
    }
  })
}

/** The batch's lots outside the round. `added` has those an earlier one added, or still may. */
export function otherLots(
  { snapshot, ask }: OrderLotFacts,
  selected: readonly string[],
  added: ReadonlySet<string>,
): OtherLot[] {
  const state = (lot: Lot): OtherLot['state'] => {
    if (added.has(lot.contribution_key)) {
      return 'added'
    }
    const leaves = lot.retired || lot.excluded
    // One whose supplier is still unknown may yet go on the order.
    const elsewhere = ask === null || boughtOnOrder(snapshot, lot.id, ask.supplierPk) === false
    return leaves || elsewhere ? 'gone' : 'remaining'
  }

  return snapshot.lots
    .filter(({ id }) => !selected.includes(id))
    .map((lot) => ({
      lotId: lot.id,
      label: lot.label,
      key: lineKeyOf(snapshot, lot),
      state: state(lot),
    }))
}

/** What a lot on the order says of its supplier part, or undefined for one that isn't on it. */
export function orderedFrom(
  { request: { ask, lots }, numbers }: Pick<OrderInput, 'request' | 'numbers'>,
  lotId: string,
) {
  const onOrder = lots.some((lot) => lot.lotId === lotId && lot.onOrder)
  if (!ask || !onOrder) {
    return undefined
  }
  const supplier = ask.supplierPk === null ? ask.spec.supplier : { pk: ask.supplierPk }
  return { supplier, label: ask.supplierLabel, chosen: numbers[lotId]?.chosen }
}
