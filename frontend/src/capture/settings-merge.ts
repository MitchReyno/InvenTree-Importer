/** @planned settings-name-what-they-replace The Batch settings panel uses it in the next change. */
import {
  permissionStanding,
  sameSaved,
  valueStanding,
  type BatchSettings,
  type BatchSettingsState,
  type CaptureBatchSettingsChangeDto,
  type CapturePurchaseOrderDto,
  type CaptureReferenceDraftDto,
  type ReplacePermission,
} from '@invimport/contracts'

/** Everything the panel saves but the stock defaults, which keep their own base and choices. */
export type Held = BatchSettingsState & { instructions: string }

/**
 * What the operator decides as one. A supplier goes with No supplier and the new record it names,
 * and a location with its new record. The order's three choices are sent together.
 */
export const SETTINGS_UNITS = [
  'title',
  'default_location',
  'supplier',
  'order_number',
  'purchase_date',
  'shared_tags',
  'auto_tags',
  'order',
  'receiving',
  'missing_sku',
  'batch_note',
  'order_note',
] as const
export type SettingsUnit = (typeof SETTINGS_UNITS)[number]
export type Unit = SettingsUnit | 'instructions'

const ORDER_UNITS = ['order', 'receiving', 'missing_sku'] as const

type Permission = ReplacePermission<Held>

/** The form's values, and the saved value each was taken from. */
export type SettingsDraft = {
  values: Held
  base: Held
  kept: { readonly [Name in Unit]?: Permission }
}

/** A unit's own choice, without the new record it names. */
function choiceOf(unit: Unit, { settings, instructions }: Held): unknown {
  const order = settings.purchase_order
  if (unit === 'instructions') {
    return instructions
  }
  if (unit === 'order') {
    return order && { draft_id: order.draft_id, enabled: order.enabled }
  }
  if (unit === 'receiving' || unit === 'missing_sku') {
    return order && order[unit]
  }
  return settings[unit]
}

function withOrderChoice(
  unit: 'order' | 'receiving' | 'missing_sku',
  into: CapturePurchaseOrderDto | null,
  from: CapturePurchaseOrderDto | null,
): CapturePurchaseOrderDto | null {
  if (unit === 'order') {
    return from && { ...(into ?? from), draft_id: from.draft_id, enabled: from.enabled }
  }
  // Neither choice means anything without an order, so losing one loses the order.
  return into && from && { ...into, [unit]: from[unit] }
}

function withChoice(unit: Unit, into: Held, from: Held): Held {
  if (unit === 'instructions') {
    return { ...into, instructions: from.instructions }
  }
  if (unit === 'order' || unit === 'receiving' || unit === 'missing_sku') {
    const order = withOrderChoice(unit, into.settings.purchase_order, from.settings.purchase_order)
    return { ...into, settings: { ...into.settings, purchase_order: order } }
  }
  return { ...into, settings: { ...into.settings, [unit]: from.settings[unit] } }
}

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

/** `into` with the unit as `from` has it, and every new record these name. */
function withUnit(unit: Unit, into: Held, from: Held, ...among: Held[]) {
  let next = withChoice(unit, into, from)
  for (const id of recordsNamed(unit, into, from, ...among)) {
    next = withRecord(next, id, recordOf(from, id))
  }
  return next
}

type Fields = Record<string, unknown>
type Merged = { values: Held; before: Held; clash: boolean }

/** One value of three: theirs unless it was changed here. Both changed is a clash, which is ours. */
function mergedValue(mine: unknown, base: unknown, saved: unknown) {
  const standing = valueStanding({ base, value: mine }, saved)
  return { value: standing === 'untouched' ? saved : mine, clash: standing === 'clash' }
}

/**
 * Both sides' changes to one new record, field by field, or null where it isn't one record: each
 * side names another, or gives it another name. Only what clashed is as it was before, so that an
 * edit the other side didn't touch still counts as one.
 */
function mergedRecord(unit: Unit, draft: SettingsDraft, saved: Held): Merged | null {
  const { values, base } = draft
  const id = recordNamed(unit, values)
  const [mine, was, now] = [values, base, saved].map((held) => id && recordOf(held, id))
  if (!id || !mine || !was || !now || mine.value.name !== now.value.name) {
    return null
  }
  const [choice, ...choices] = [values, base, saved].map((held) => choiceOf(unit, held))
  const chosen = mergedValue(choice, choices[0], choices[1])
  const merged = withChoice(unit, values, sameSaved(chosen.value, choice) ? values : saved)
  if (recordNamed(unit, merged) !== id) {
    return null
  }
  // Another client's edit to the new record this side replaced counts too.
  const first = recordNamed(unit, base)
  const left = first !== null && first !== id ? first : null
  const replaced = left ? recordOf(base, left) : undefined
  const replacedNow = left ? recordOf(saved, left) : undefined
  const record: Fields = {}
  const before: Fields = {}
  let clash = chosen.clash || !sameSaved(replaced?.value ?? null, replacedNow?.value ?? null)
  for (const [field, value] of Object.entries(mine.value)) {
    const [from, theirs] = [was, now].map((each) => (each.value as Fields)[field])
    const each = mergedValue(value, from, theirs)
    record[field] = each.value
    before[field] = each.clash ? from : theirs
    clash ||= each.clash
  }

  const recorded = (held: Held, value: Fields) =>
    withRecord(held, id, { ...mine, value } as unknown as CaptureReferenceDraftDto)

  const earlier = recorded(withChoice(unit, merged, chosen.clash ? base : saved), before)
  return {
    values: recorded(merged, record),
    before: replaced ? withRecord(earlier, replaced.draft_id, replaced) : earlier,
    clash,
  }
}

/**
 * The form with a supplier or location both sides now choose taken as seen, so that only what they
 * did to its new record is compared.
 */
function withAgreedChoice(unit: Unit, draft: SettingsDraft, saved: Held): SettingsDraft {
  const named = recordNamed(unit, draft.values) !== null
  const agreed = named && sameSaved(choiceOf(unit, draft.values), choiceOf(unit, saved))
  return agreed ? { ...draft, base: withChoice(unit, draft.base, saved) } : draft
}

const without = (kept: SettingsDraft['kept'], unit: Unit) => {
  const { [unit]: _ended, ...others } = kept
  return others
}

/**
 * `base` without an order again, if it had none, for when one of the order's choices still waits.
 * Taking another of them took them all.
 */
const withoutFirstOrder = (base: Held, earlier: Held): Held =>
  earlier.settings.purchase_order
    ? base
    : { ...base, settings: { ...base.settings, purchase_order: null } }

type MergeRules = {
  units: readonly Unit[]
  /** The units whose draft may replace a value saved since. */
  permitted: ReadonlySet<Unit>
}

/**
 * Takes the saved values into the form. A unit not edited here follows; an edit stays, and once
 * its saved value is one it may replace, it is based on that. Gives the units both sides changed.
 * Each is compared as it was given, because taking one of the order's choices can take them all.
 */
export function mergeSaved(
  draft: SettingsDraft,
  saved: Held,
  { units, permitted }: MergeRules,
): { draft: SettingsDraft; conflicts: Unit[] } {
  const conflicts: Unit[] = []
  const given = withStalePermissionsEnded(draft, saved, units)
  const { values, base } = given
  let next = given
  for (const unit of units) {
    const same = comparing(unit, values)
    const based = withUnit(unit, next.base, saved, values)
    const kept = without(next.kept, unit)
    const compared = withAgreedChoice(unit, given, saved)
    const standing = valueStanding({ base: compared.base, value: values }, saved, { same })
    if (standing === 'edited') {
      next = { ...next, base: based }
    } else if (standing === 'untouched') {
      next = { ...next, values: withUnit(unit, next.values, saved), base: based, kept }
    } else if (standing === 'agreed') {
      next = { ...next, base: based, kept }
    } else if (standing === 'clash') {
      const merged = mergedRecord(unit, compared, saved)
      const mine = merged ? withUnit(unit, next.values, merged.values) : next.values
      if (merged && !merged.clash) {
        next = { ...next, values: mine, base: based, kept }
        continue
      }
      conflicts.push(unit)
      if (permitted.has(unit)) {
        const permission = {
          draft: mine,
          before: merged?.before ?? compared.base,
        }
        next = { ...next, values: mine, base: based, kept: { ...kept, [unit]: permission } }
      }
    }
  }
  const refused = ORDER_UNITS.some((unit) => conflicts.includes(unit) && !permitted.has(unit))
  next = { ...next, base: refused ? withoutFirstOrder(next.base, base) : next.base }
  return { draft: units.includes('supplier') ? withOtherRecords(next, saved) : next, conflicts }
}

/**
 * New records that neither a unit nor a permission names, such as one a Part names, are shown and
 * compared as saved. A permission's are still what it goes back to when it ends. One no
 * longer saved stays in the values alone. The page sends no record that its settings don't use.
 */
function withOtherRecords(draft: SettingsDraft, saved: Held): SettingsDraft {
  const { values, base, kept } = draft
  const named = new Set<string>()
  for (const unit of ['supplier', 'default_location'] as const) {
    const permission = kept[unit]
    const held = permission ? [values, base, permission.before] : [values, base]
    recordsNamed(unit, ...held).forEach((id) => named.add(id))
  }
  const others = saved.drafts.filter(({ draft_id: id }) => !named.has(id))
  return {
    ...draft,
    values: others.reduce((held, record) => withRecord(held, record.draft_id, record), values),
    base: {
      ...base,
      drafts: [...base.drafts.filter(({ draft_id: id }) => named.has(id)), ...others],
    },
  }
}

/** `base` with each new record a permission was for, and `values` no longer name, as it was before. */
function withUnusedAsBefore(unit: Unit, { values, base }: SettingsDraft, permission: Permission) {
  const used = recordsNamed(unit, values)
  const unused = [...recordsNamed(unit, permission.draft)].filter((id) => !used.has(id))
  return unused.reduce((held, id) => withRecord(held, id, recordOf(permission.before, id)), base)
}

const withPermissionEnded = (
  draft: SettingsDraft,
  unit: Unit,
  { draft: allowed, before }: Permission,
): SettingsDraft => ({
  ...draft,
  base: withUnit(unit, draft.base, before, allowed, draft.values),
  kept: without(draft.kept, unit),
})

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
    const kept = without(next.kept, unit)
    if (same(values, base)) {
      next = { ...next, base: withUnusedAsBefore(unit, next, permission), kept }
      continue
    }
    const standing = permissionStanding(values, permission, { same })
    if (standing === 'put back') {
      next = { ...next, values: withUnit(unit, values, base, permission.draft), kept }
    } else if (standing === 'ended') {
      next = withPermissionEnded(next, unit, permission)
    }
  }
  return next
}

/** The units a save changed. */
function unitsSent({
  settings,
  drafts,
}: Pick<CaptureBatchSettingsChangeDto, 'settings' | 'drafts'>) {
  const sent = new Set<Unit>()
  for (const name of Object.keys(settings) as (keyof BatchSettings)[]) {
    for (const unit of name === 'purchase_order' ? ORDER_UNITS : [name]) {
      sent.add(unit)
    }
  }
  drafts.forEach(({ kind }) => sent.add(kind === 'company' ? 'supplier' : 'default_location'))
  return sent
}

/**
 * `into` with what a save changed, each setting and new record as `from` has it. A record it
 * dropped that is still `saved`, because a Part names it, stays as it was: dropping one says
 * nothing of what it holds by then.
 */
function withSent(
  into: Held,
  change: Pick<CaptureBatchSettingsChangeDto, 'settings' | 'drafts'>,
  from: Held,
  saved: Held,
): Held {
  const { settings } = change
  const drafts = change.drafts.filter(({ draft_id: id, value }) => value ?? !recordOf(saved, id))
  const names = Object.keys(settings) as (keyof BatchSettings)[]
  const sent = Object.fromEntries(names.map((name) => [name, from.settings[name]]))
  return drafts.reduce((held, { draft_id: id }) => withRecord(held, id, recordOf(from, id)), {
    ...into,
    settings: { ...into.settings, ...sent },
  })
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
 * The form once its own save of the settings is confirmed as `saved`. Only what it sent was seen:
 * the rest of a supplier can have been changed elsewhere since its base.
 */
export function afterSave(
  draft: SettingsDraft,
  change: Pick<CaptureBatchSettingsChangeDto, 'settings' | 'drafts'>,
  saved: Held,
): SettingsDraft {
  const sent = unitsSent(change)
  const values = Object.entries(change.settings).map(([name, edit]) => [name, edit.value])
  const asSent = {
    settings: Object.fromEntries(values),
    drafts: change.drafts
      .filter(({ value }) => value !== null)
      .map(({ draft_id, kind, value }) => ({ draft_id, kind, value })),
    instructions: '',
  } as Held

  const withoutSent = (kept: SettingsDraft['kept']) => [...sent].reduce(without, kept)

  const base = withSent(withoutRetired(draft.base, saved), change, asSent, saved)
  const own = mergeSaved(
    { ...draft, base, kept: withoutSent(draft.kept) },
    withSent(base, change, saved, saved),
    { units: SETTINGS_UNITS.filter((unit) => sent.has(unit)), permitted: sent },
  ).draft
  return mergeSaved({ ...own, kept: withoutSent(own.kept) }, saved, {
    units: SETTINGS_UNITS,
    permitted: new Set(),
  }).draft
}

/** The form with these units as saved, dropping what was changed in them. */
export function putBack(draft: SettingsDraft, saved: Held, units: readonly Unit[]): SettingsDraft {
  let { values, base, kept } = draft
  for (const unit of units) {
    base = withUnit(unit, base, saved, values)
    values = withUnit(unit, values, saved)
    kept = without(kept, unit)
  }
  const waiting = ORDER_UNITS.some((unit) => !sameUnit(unit, values, saved))
  return { ...draft, values, base: waiting ? withoutFirstOrder(base, draft.base) : base, kept }
}

/** The form once its own save of the instructions is confirmed. */
export const afterInstructions = (draft: SettingsDraft, text: string): SettingsDraft => ({
  ...draft,
  base: { ...draft.base, instructions: text },
  kept: without(draft.kept, 'instructions'),
})

type Logo = Extract<CaptureReferenceDraftDto, { kind: 'company' }>['value']['logo']

/** The form with an uploaded logo on its new supplier, which changes that one like any edit. */
export const withLogo = (draft: SettingsDraft, id: string, logo: Logo): SettingsDraft =>
  afterChange({
    ...draft,
    values: {
      ...draft.values,
      drafts: draft.values.drafts.map((record) =>
        record.draft_id === id && record.kind === 'company'
          ? { ...record, value: { ...record.value, logo } }
          : record,
      ),
    },
  })
