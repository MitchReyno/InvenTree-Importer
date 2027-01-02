/** @planned settings-name-what-they-replace The Batch settings panel uses it in the next change. */
import {
  permissionStanding,
  sameSaved,
  valueStanding,
  type BatchSetting,
  type BatchSettingsState,
  type CaptureBatchSettingsChangeDto,
  type CaptureReferenceDraftDto,
  type ReplacePermission,
} from '@invimport/contracts'

/** Everything the panel saves but the stock defaults, which keep their own base and choices. */
export type Held = BatchSettingsState & { instructions: string }

/**
 * What the operator decides as one: each setting whole, exactly as the server compares it. A
 * supplier or location includes all of the new record it names.
 */
export const SETTINGS_UNITS = [
  'title',
  'default_location',
  'supplier',
  'order_number',
  'purchase_date',
  'shared_tags',
  'auto_tags',
  'purchase_order',
  'batch_note',
  'order_note',
] as const satisfies readonly BatchSetting[]
export type Unit = BatchSetting | 'instructions'

type Permission = ReplacePermission<Held>

/** The form's values, and the saved value each was taken from. */
export type SettingsDraft = {
  values: Held
  base: Held
  kept: { readonly [Name in Unit]?: Permission }
}

/** A unit's own choice, without the new record it names. */
const choiceOf = (unit: Unit, { settings, instructions }: Held): unknown =>
  unit === 'instructions' ? instructions : settings[unit]

const withChoice = (unit: Unit, into: Held, from: Held): Held =>
  unit === 'instructions'
    ? { ...into, instructions: from.instructions }
    : { ...into, settings: { ...into.settings, [unit]: from.settings[unit] } }

/** The new record a unit names, if it names one. */
function recordNamed(unit: Unit, { settings }: Held) {
  const { default_location: location, supplier } = settings
  if (unit === 'default_location') {
    return location.mode === 'draft' ? location.draft_id : null
  }
  if (unit === 'supplier') {
    return supplier.selection.mode === 'draft' ? supplier.selection.draft_id : null
  }
  return null
}

const recordsNamed = (unit: Unit, ...held: Held[]) =>
  new Set(held.map((each) => recordNamed(unit, each)).filter((id) => id !== null))

const recordOf = ({ drafts }: Held, id: string) => drafts.find((draft) => draft.draft_id === id)

function withRecord(into: Held, id: string, record: CaptureReferenceDraftDto | undefined): Held {
  const others = into.drafts.filter((draft) => draft.draft_id !== id)
  if (!record) {
    return { ...into, drafts: others }
  }
  const drafts = recordOf(into, id)
    ? into.drafts.map((draft) => (draft.draft_id === id ? record : draft))
    : [...others, record]
  return { ...into, drafts }
}

/** Whether both hold the same choice and, of each new record either or `among` names, the same. */
export function sameUnit(unit: Unit, left: Held, right: Held, ...among: Held[]) {
  const records = [...recordsNamed(unit, left, right, ...among)]
  return (
    sameSaved(choiceOf(unit, left), choiceOf(unit, right)) &&
    records.every((id) =>
      sameSaved(recordOf(left, id)?.value ?? null, recordOf(right, id)?.value ?? null),
    )
  )
}

/** Compares a unit in two forms, with every new record it names there or in `values`. */
const comparing = (unit: Unit, values: Held) => (left: Held, right: Held) =>
  sameUnit(unit, left, right, values)

/** `into` with the unit as `from` has it: its choice, and the new record that it or `also` names. */
const withUnit = (unit: Unit, into: Held, from: Held, ...also: Held[]) =>
  [...recordsNamed(unit, from, ...also)].reduce(
    (held, id) => withRecord(held, id, recordOf(from, id)),
    withChoice(unit, into, from),
  )

const without = (kept: SettingsDraft['kept'], unit: Unit) => {
  const { [unit]: _ended, ...others } = kept
  return others
}

type MergeRules = {
  units: readonly Unit[]
  /** The units whose draft may replace a value saved since. */
  permitted: ReadonlySet<Unit>
}

/**
 * Takes the saved values into the form. A unit not edited here follows; an edit stays, and once
 * its saved value is one it may replace, it is based on that. Gives the units both sides changed.
 */
export function mergeSaved(
  draft: SettingsDraft,
  saved: Held,
  { units, permitted }: MergeRules,
): { draft: SettingsDraft; conflicts: Unit[] } {
  const conflicts: Unit[] = []
  let next = withStalePermissionsEnded(draft, saved, units)
  const { values, base } = next
  for (const unit of units) {
    const same = comparing(unit, values)
    const standing = valueStanding({ base, value: values }, saved, { same })
    if (standing === 'clash') {
      // TODO(#2002): keeping a setting with several details takes the operator's whole version.
      conflicts.push(unit)
    }
    if (standing === 'clash' && !permitted.has(unit)) {
      continue
    }
    const permission = { draft: values, before: base }
    next = {
      values: standing === 'untouched' ? withUnit(unit, next.values, saved) : next.values,
      base: withUnit(unit, next.base, saved, values),
      kept: standing === 'clash' ? { ...next.kept, [unit]: permission } : next.kept,
    }
  }
  const settings = units.some((unit) => unit !== 'instructions')
  return { draft: settings ? withOtherRecords(next, saved) : next, conflicts }
}

/** The new records whose first seen values are held: those chosen here, before or by permission. */
const recordsHeld = ({ values, base, kept }: SettingsDraft) =>
  new Set([
    ...recordsNamed('supplier', values, kept.supplier?.before ?? base),
    ...recordsNamed('default_location', values, kept.default_location?.before ?? base),
  ])

/**
 * A new record that nothing here chooses is shown and compared as it is saved, so it is first seen
 * as it is when it is picked. A permission holds the one it can go back to, and not another client's.
 */
function withOtherRecords(draft: SettingsDraft, saved: Held): SettingsDraft {
  const { values, base, kept } = draft
  const chosen = recordsHeld(draft)
  const others = saved.drafts.filter(({ draft_id: id }) => !chosen.has(id))
  const held = base.drafts.filter(({ draft_id: id }) => chosen.has(id))
  return {
    values: others.reduce((into, record) => withRecord(into, record.draft_id, record), values),
    base: { ...base, drafts: [...held, ...others] },
    kept,
  }
}

/** Without the permission: the draft is compared with what the operator first saw again. */
const withPermissionEnded = (
  draft: SettingsDraft,
  unit: Unit,
  permission: Permission,
): SettingsDraft => ({
  ...draft,
  base: withUnit(unit, draft.base, permission.before, permission.draft),
  kept: without(draft.kept, unit),
})

/**
 * Without the permission, showing what is saved, which the operator went back to. A record it was
 * for, no longer shown, is compared with what was first seen of it again.
 */
function withSavedAccepted(
  { values, base, kept }: SettingsDraft,
  unit: Unit,
  { draft, before }: Permission,
): SettingsDraft {
  const shown = withUnit(unit, values, base)
  const allowed = recordNamed(unit, draft)
  const left = allowed !== recordNamed(unit, shown) ? allowed : null
  return {
    values: shown,
    base: left ? withRecord(base, left, recordOf(before, left)) : base,
    kept: without(kept, unit),
  }
}

/** Ends each permission, so its draft is compared with what the operator first saw again. */
export const withPermissionsEnded = (draft: SettingsDraft): SettingsDraft =>
  permissions(draft).reduce((next, [unit, each]) => withPermissionEnded(next, unit, each), draft)

/** A permission is for the saved value it was given over, and for no later one. */
const withStalePermissionsEnded = (draft: SettingsDraft, saved: Held, units: readonly Unit[]) =>
  permissions(draft)
    .filter(([unit]) => units.includes(unit) && !sameUnit(unit, draft.base, saved, draft.values))
    .reduce((next, [unit, each]) => withPermissionEnded(next, unit, each), draft)

const permissions = ({ kept }: SettingsDraft) => Object.entries(kept) as [Unit, Permission][]

/**
 * The form after the operator changed it. A permission lasts while its draft does: put back, the
 * field shows the saved value, and changed to anything else, it may replace that no longer. With
 * nothing left unsaved it isn't needed.
 */
export function afterChange(draft: SettingsDraft): SettingsDraft {
  let next = draft
  for (const [unit, permission] of permissions(draft)) {
    const { values, base } = next
    const same = comparing(unit, values)
    const standing = permissionStanding(values, permission, { same })
    if (standing === 'put back' || same(values, base)) {
      next = withSavedAccepted(next, unit, permission)
    } else if (standing === 'ended') {
      next = withPermissionEnded(next, unit, permission)
    }
  }
  return next
}

/** `values` with what a save sent, which says whether any of it changed since. */
function withSent(
  values: Held,
  { settings, drafts }: Pick<CaptureBatchSettingsChangeDto, 'settings' | 'drafts'>,
): Held {
  const sent = Object.fromEntries(
    Object.entries(settings).map(([name, { value }]) => [name, value]),
  )
  return drafts.reduce(
    (into, { draft_id: id, kind, value }) =>
      value
        ? withRecord(into, id, { draft_id: id, kind, value } as CaptureReferenceDraftDto)
        : into,
    { ...values, settings: { ...values.settings, ...sent } },
  )
}

/**
 * `base` without the records a save retired. One the settings used can also have been dropped by
 * another client, so that stays for the operator to decide.
 */
function withoutRetired(base: Held, saved: Held): Held {
  const used = new Set([
    ...recordsNamed('supplier', base),
    ...recordsNamed('default_location', base),
  ])
  const drafts = base.drafts.filter(({ draft_id: id }) => used.has(id) || recordOf(saved, id))
  return { ...base, drafts }
}

/**
 * The form once its own save of the settings is confirmed as `saved`. Only the settings it sent were
 * seen, each of them whole. One unchanged since takes the server's form of it.
 */
export function afterSave(
  draft: SettingsDraft,
  change: Pick<CaptureBatchSettingsChangeDto, 'settings' | 'drafts'>,
  saved: Held,
): SettingsDraft {
  const sent = withSent(draft.values, change)
  let next = draft
  // A new record it sent is part of the setting that names it.
  for (const unit of Object.keys(change.settings) as BatchSetting[]) {
    const unchanged = sameUnit(unit, draft.values, sent)
    next = {
      values: unchanged ? withUnit(unit, next.values, saved) : next.values,
      base: withUnit(unit, next.base, saved),
      kept: without(next.kept, unit),
    }
  }
  const settled = { ...next, base: withoutRetired(next.base, saved) }
  return mergeSaved(settled, saved, { units: SETTINGS_UNITS, permitted: new Set() }).draft
}

/**
 * The form with these units as saved, dropping what was changed in them and in each new record they
 * named. No other unit moves, as its save can be on its way.
 */
export const putBack = (draft: SettingsDraft, saved: Held, units: readonly Unit[]): SettingsDraft =>
  units.reduce(({ values, base, kept }, unit) => {
    const named = [values, base, kept[unit]?.before ?? base]
    return {
      values: withUnit(unit, values, saved, ...named),
      base: withUnit(unit, base, saved, ...named),
      kept: without(kept, unit),
    }
  }, draft)

/** The form once its own save of the instructions is confirmed. */
export const afterInstructions = (draft: SettingsDraft, text: string): SettingsDraft => ({
  ...draft,
  base: { ...draft.base, instructions: text },
  kept: without(draft.kept, 'instructions'),
})

type Logo = Extract<CaptureReferenceDraftDto, { kind: 'company' }>['value']['logo']

/**
 * The form with an uploaded logo on its new supplier, which changes that one like any edit. One no
 * longer chosen, with nothing else entered, may show a later save than the logo was chosen over, so
 * it stays as it is.
 */
export function withLogo(draft: SettingsDraft, id: string, logo: Logo): SettingsDraft {
  const record = recordOf(draft.values, id)
  const seen = recordOf(draft.base, id)
  const entered = !sameSaved(seen?.value ?? null, record?.value ?? null)
  if (record?.kind !== 'company' || !(entered || recordsHeld(draft).has(id))) {
    return draft
  }
  const values = withRecord(draft.values, id, { ...record, value: { ...record.value, logo } })
  return afterChange({ ...draft, values })
}
