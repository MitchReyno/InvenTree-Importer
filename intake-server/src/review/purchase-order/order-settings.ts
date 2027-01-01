import {
  ORDER_NUMBER_MAX_CHARACTERS,
  storedText,
  type CaptureReferenceDraftDto,
  type CaptureSettingsIntentDto,
} from '@invimport/contracts'

type Settings = CaptureSettingsIntentDto
type Drafts = readonly Pick<CaptureReferenceDraftDto, 'draft_id' | 'value'>[]

/** The settings an order is made with, as they reach it. */
function madeWith({ supplier, order }: Settings, drafts: Drafts = []) {
  const { absent, selection } = supplier
  const { reference, purchase_date: date } = order
  let chosen: string | null = null
  if (!absent && selection.mode === 'existing') {
    chosen = `company:${selection.reference.pk}`
  } else if (!absent && selection.mode === 'draft') {
    const draft = drafts.find((item) => item.draft_id === selection.draft_id)
    chosen = `draft:${selection.draft_id}:${storedText(draft?.value.name ?? '')}`
  }
  return {
    supplier: chosen,
    order_number: reference.mode === 'manual' ? storedText(reference.value) || null : null,
    purchase_date: date.mode === 'manual' ? date.value : null,
  }
}

/** A save that stops using the order the batch has, by turning it off or naming another. */
export function leavesOrder(was: Settings | undefined, now: Settings) {
  const { purchase_order: order } = was ?? {}
  return (
    order?.enabled === true &&
    (now.purchase_order?.enabled !== true || now.purchase_order.draft_id !== order.draft_id)
  )
}

/** A save that starts using an order, by turning it on or naming another. */
export function takesOrder(was: Settings | undefined, now: Settings) {
  const { purchase_order: order } = now
  return (
    order?.enabled === true &&
    (was?.purchase_order?.enabled !== true || was.purchase_order.draft_id !== order.draft_id)
  )
}

/** What a save changes of the settings an order was made with, by name. */
export function changedOrderFields(
  was: { intent: Settings; drafts: Drafts },
  now: { intent: Settings; drafts: Drafts },
) {
  const [before, after] = [madeWith(was.intent, was.drafts), madeWith(now.intent, now.drafts)]
  return (['supplier', 'order_number', 'purchase_date'] as const).filter(
    (field) => before[field] !== after[field],
  )
}

/** A number InvenTree would refuse, unless the batch had it already. */
export function refusedNumber(was: Settings | undefined, now: Settings) {
  const { order_number: number } = madeWith(now)
  return (
    number !== null &&
    [...number].length > ORDER_NUMBER_MAX_CHARACTERS &&
    (!was || madeWith(was).order_number !== number)
  )
}
