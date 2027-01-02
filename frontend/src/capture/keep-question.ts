import { sameSaved, type CaptureReferenceDraftDto } from '@invimport/contracts'
import { mergeSaved, recordNamed, recordOf, sameUnit, type Held } from './settings-merge'
import { referenceLabel, savedValues, settingsDraft, type SettingsForm } from './settings-model'
import type { Snapshot } from './types'

/** The settings that Keep my edits takes whole, with every detail of a new record. */
const WHOLE_UNITS = ['supplier', 'default_location'] as const
type WholeUnit = (typeof WHOLE_UNITS)[number]

const UNIT_LABELS = { supplier: 'Supplier', default_location: 'Default location' }

/** What the operator reads before Keep my edits, and each thing it would replace. */
export type KeepQuestion = { lead: string; replaced: readonly string[] }

/** A detail of a new record, labelled as its field is. */
type Detail = { label: string; value: string | boolean | object | null; text: string }

/** A location choice that names no location. */
const NO_LOCATION = { unset: 'none', unknown: 'unknown', clear: 'explicitly no location' }

const written = (text: string) => (text.trim() ? `“${text}”` : 'none')

function selectionText(unit: WholeUnit, batch: Snapshot, held: Held) {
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
function choiceText(unit: WholeUnit, batch: Snapshot, held: Held) {
  const text = selectionText(unit, batch, held)
  if (unit !== 'supplier' || !held.settings.supplier.absent) {
    return text
  }
  return text === 'none' ? 'No supplier' : `No supplier, in place of ${text}`
}

/** A new record's details, its name first. One that isn't there has none of them. */
function detailsOf(
  unit: WholeUnit,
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

/** Each thing in `saved` that keeping `values` would replace for one setting. */
function replacedIn(unit: WholeUnit, batch: Snapshot, saved: Held, values: Held): string[] {
  const replaced: string[] = []
  const [theirs, mine] = [saved, values].map((held) => choiceText(unit, batch, held))
  if (theirs !== mine || !sameSaved(saved.settings[unit], values.settings[unit])) {
    const chosen = theirs === mine ? `another ${mine}` : mine
    replaced.push(`${UNIT_LABELS[unit]}: ${theirs} becomes ${chosen}`)
  }

  const addDetails = (theirId: string | null, myId: string | null, of = '') => {
    const before = detailsOf(unit, batch, recordOf(saved, theirId ?? ''), 'theirs')
    const after = detailsOf(unit, batch, recordOf(values, myId ?? ''), 'yours')
    before.forEach(({ label, value, text }, index) => {
      // The choice above already gives the name.
      const said = !of && index === 0
      if (!said && !sameSaved(value, after[index].value)) {
        replaced.push(`${label}${of}: ${text} becomes ${after[index].text}`)
      }
    })
  }

  const theirRecord = recordNamed(unit, saved)
  const myRecord = recordNamed(unit, values)
  if (theirRecord) {
    addDetails(theirRecord, myRecord)
  }
  // One that a Part also uses can be saved without being their choice.
  const keptByPart = myRecord && myRecord !== theirRecord ? recordOf(saved, myRecord) : undefined
  if (keptByPart) {
    addDetails(myRecord, myRecord, ` of “${keptByPart.value.name}”`)
  }
  return replaced
}

/**
 * What Keep my edits would replace for a supplier or location that both sides changed, or null.
 * `unread` says that the batch isn't yet the one that refused the save.
 */
export function keepQuestion(
  batch: Snapshot,
  form: SettingsForm,
  { unread }: { unread: boolean },
): KeepQuestion | null {
  const draft = settingsDraft(form)
  if (unread) {
    const edited = WHOLE_UNITS.filter((unit) => !sameUnit(unit, draft.values, draft.base))
    const names = edited.map((unit) => UNIT_LABELS[unit].toLowerCase()).join(' or ')
    return names
      ? {
          lead: `Keep my edits may replace a newer ${names}. What was saved since isn’t known yet.`,
          replaced: [],
        }
      : null
  }
  const saved = savedValues(batch, draft.base.instructions)
  const { conflicts } = mergeSaved(draft, saved, { units: WHOLE_UNITS, permitted: new Set() })
  const replaced = WHOLE_UNITS.filter((unit) => conflicts.includes(unit)).flatMap((unit) =>
    replacedIn(unit, batch, saved, draft.values),
  )
  return replaced.length
    ? { lead: 'Keep my edits would replace what was saved since:', replaced }
    : null
}
