import { sameSaved, type CaptureReferenceDraftDto } from '@invimport/contracts'
import { MISSING_SKU, RECEIVING } from './order-choices'
import { mergeSaved, recordNamed, recordOf, sameUnit, type Held } from './settings-merge'
import { referenceLabel, savedValues, settingsDraft, type SettingsForm } from './settings-model'
import type { Snapshot } from './types'

/** A setting whose new record's details Keep my edits takes with it. */
type RecordUnit = 'supplier' | 'default_location'

/** The settings with several details, which Keep my edits takes whole. */
const WHOLE_UNITS = ['supplier', 'default_location', 'purchase_order'] as const

const UNIT_LABELS = {
  supplier: 'Supplier',
  default_location: 'Default location',
  purchase_order: 'Purchase order',
}

const either = new Intl.ListFormat('en', { type: 'disjunction' })

/** What the operator reads before Keep my edits, and each thing it would replace. */
export type KeepQuestion = { lead: string; replaced: readonly string[] }

/** A detail of a setting, labelled as its field is. */
type Detail = { label: string; value: string | boolean | object | null; text: string }

/** A location choice that names no location. */
const NO_LOCATION = { unset: 'none', unknown: 'unknown', clear: 'explicitly no location' }

const written = (text: string) => (text.trim() ? `“${text}”` : 'none')

function selectionText(unit: RecordUnit, batch: Snapshot, held: Held) {
  const { supplier, default_location: location } = held.settings
  const named = recordNamed(unit, held)
  if (named) {
    const kind = unit === 'supplier' ? 'new supplier' : 'new location'
    return `${kind} “${recordOf(held, named)?.value.name ?? ''}”`
  }
  if (unit === 'default_location') {
    if (location.mode === 'set') {
      return referenceLabel(batch, location.value.observation_id)
    }
    return location.mode === 'draft' ? 'none' : NO_LOCATION[location.mode]
  }
  return supplier.selection.mode === 'existing'
    ? referenceLabel(batch, supplier.selection.reference.observation_id)
    : 'none'
}

/** The choice as the operator sees it. No supplier keeps the one chosen under it. */
function choiceText(unit: RecordUnit, batch: Snapshot, held: Held) {
  const text = selectionText(unit, batch, held)
  if (unit !== 'supplier' || !held.settings.supplier.absent) {
    return text
  }
  return text === 'none' ? 'No supplier' : `No supplier, in place of ${text}`
}

/** A new record's details, its name first. One that isn't there has none of them. */
function detailsOf(
  unit: RecordUnit,
  batch: Snapshot,
  record: CaptureReferenceDraftDto | undefined,
  logoText: string,
): Detail[] {
  const name = record?.value.name ?? ''
  const description = record?.value.description ?? ''
  if (unit === 'default_location') {
    const parent = record?.kind === 'location' ? record.value.parent : null
    const parentText = parent ? referenceLabel(batch, parent.observation_id) : 'none'
    return [
      { label: 'Location name', value: name, text: written(name) },
      { label: 'Location description', value: description, text: written(description) },
      { label: 'Parent location', value: parent, text: parentText },
    ]
  }
  const company = record?.kind === 'company' ? record.value : null
  const maker = company?.also_manufacturer ?? false
  const logo = company?.logo ?? null
  return [
    { label: 'Supplier name', value: name, text: written(name) },
    { label: 'Supplier description', value: description, text: written(description) },
    { label: 'Also set as manufacturer', value: maker, text: maker ? 'on' : 'off' },
    { label: 'Supplier logo', value: logo, text: logo ? logoText : 'none' },
  ]
}

/** A line for each detail that differs; the two lists hold the same details in one order. */
const replacedDetails = (theirs: Detail[], mine: Detail[], of = '') =>
  theirs.flatMap(({ label, value, text }, index) =>
    sameSaved(value, mine[index].value)
      ? []
      : [`${label}${of}: ${text} becomes ${mine[index].text}`],
  )

/** Each thing in `saved` that keeping `values` would replace for a setting with a new record. */
function replacedIn(unit: RecordUnit, batch: Snapshot, saved: Held, values: Held): string[] {
  const replaced: string[] = []
  const [theirs, mine] = [saved, values].map((held) => choiceText(unit, batch, held))
  if (theirs !== mine || !sameSaved(saved.settings[unit], values.settings[unit])) {
    const chosen = theirs === mine ? `another ${mine}` : mine
    replaced.push(`${UNIT_LABELS[unit]}: ${theirs} becomes ${chosen}`)
  }

  const details = (held: Held, id: string, logoText: string) =>
    detailsOf(unit, batch, recordOf(held, id), logoText)

  const theirRecord = recordNamed(unit, saved)
  const myRecord = recordNamed(unit, values)
  if (theirRecord) {
    // The choice above already gives the name.
    const theirDetails = details(saved, theirRecord, 'theirs').slice(1)
    replaced.push(
      ...replacedDetails(theirDetails, details(values, myRecord ?? '', 'yours').slice(1)),
    )
  }
  // One that a Part also uses can be saved without being their choice.
  const keptByPart = myRecord && myRecord !== theirRecord ? recordOf(saved, myRecord) : undefined
  if (keptByPart) {
    replaced.push(
      ...replacedDetails(
        details(saved, keptByPart.draft_id, 'theirs'),
        details(values, keptByPart.draft_id, 'yours'),
        ` of “${keptByPart.value.name}”`,
      ),
    )
  }
  return replaced
}

type Order = Held['settings']['purchase_order']

const orderText = (order: Order) => {
  if (!order) {
    return 'none'
  }
  return order.enabled ? 'on' : 'off'
}

/** The choices an order has of its own. */
function orderDetails(order: Order): Detail[] {
  const receiving = RECEIVING.choices.find(({ id }) => id === order?.receiving)
  const missingSku = MISSING_SKU.choices.find(({ id }) => id === order?.missing_sku)
  return [
    {
      label: RECEIVING.legend,
      value: receiving?.id ?? null,
      text: written(receiving?.label ?? ''),
    },
    {
      label: MISSING_SKU.legend,
      value: missingSku?.id ?? null,
      text: written(missingSku?.label ?? ''),
    },
  ]
}

function replacedInOrder(theirs: Order, mine: Order): string[] {
  const label = UNIT_LABELS.purchase_order
  const details = theirs ? replacedDetails(orderDetails(theirs), orderDetails(mine)) : []
  if (orderText(theirs) !== orderText(mine)) {
    return [`${label}: ${orderText(theirs)} becomes ${orderText(mine)}`, ...details]
  }
  return theirs?.draft_id === mine?.draft_id
    ? details
    : [`${label}: theirs becomes yours`, ...details]
}

/**
 * What Keep my edits would replace in the supplier, default location and purchase order, where both
 * sides changed one, or null. `unread` says that the refused save may have met a newer batch, which
 * matters only while this one explains nothing.
 */
export function keepQuestion(
  batch: Snapshot,
  form: SettingsForm,
  { unread }: { unread: boolean },
): KeepQuestion | null {
  const draft = settingsDraft(form)
  const saved = savedValues(batch, draft.base.instructions)
  const { conflicts } = mergeSaved(draft, saved, { units: WHOLE_UNITS, permitted: new Set() })
  const replaced = WHOLE_UNITS.filter((unit) => conflicts.includes(unit)).flatMap((unit) =>
    unit === 'purchase_order'
      ? replacedInOrder(saved.settings.purchase_order, draft.values.settings.purchase_order)
      : replacedIn(unit, batch, saved, draft.values),
  )
  if (replaced.length) {
    return { lead: 'Keep my edits would replace what was saved since:', replaced }
  }

  const edited = WHOLE_UNITS.filter((unit) => !sameUnit(unit, draft.values, draft.base))
  if (!unread || !edited.length) {
    return null
  }
  const names = either.format(edited.map((unit) => UNIT_LABELS[unit].toLowerCase()))
  return {
    lead: `Keep my edits may replace a newer ${names}. What was saved since isn’t known yet.`,
    replaced: [],
  }
}
