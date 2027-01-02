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

/** A chosen logo waiting for its new supplier is a change to that supplier. */
const logoWaitsFor = (unit: Unit, values: Held, logoFor?: string | null) =>
  unit === 'supplier' && Boolean(logoFor) && recordNamed(unit, values) === logoFor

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
 * edit the other side didn't touch still counts as one. A logo on its way is a change to that field.
 */
function mergedRecord(
  unit: Unit,
  { values, base }: SettingsDraft,
  saved: Held,
  logoWaits: boolean,
): Merged | null {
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
  // Only this side gives up the other new record it replaces, so an edit to that elsewhere counts.
  const replaced = recordNamed(unit, base)
  const givesUp = replaced !== id && replaced === recordNamed(unit, saved)
  const [givenUp, givenUpNow] = [base, saved].map((held) =>
    replaced && givesUp ? recordOf(held, replaced) : undefined,
  )
  const record: Fields = {}
  const before: Fields = {}
  let clash = chosen.clash || !sameSaved(givenUp?.value ?? null, givenUpNow?.value ?? null)
  for (const [field, value] of Object.entries(mine.value)) {
    const [from, theirs] = [was, now].map((each) => (each.value as Fields)[field])
    const each = mergedValue(value, from, theirs)
    const logoClash = logoWaits && field === 'logo' && !sameSaved(theirs, from)
    record[field] = each.value
    before[field] = each.clash || logoClash ? from : theirs
    clash ||= each.clash || logoClash
  }

  const recorded = (held: Held, value: Fields) =>
    withRecord(held, id, { ...mine, value } as unknown as CaptureReferenceDraftDto)

  const earlier = recorded(withChoice(unit, merged, chosen.clash ? base : saved), before)
  return {
    values: recorded(merged, record),
    before: givenUp ? withRecord(earlier, givenUp.draft_id, givenUp) : earlier,
    clash,
  }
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
  /** The new supplier a chosen logo is waiting for. */
  logoFor?: string | null
}

/**
 * Takes the saved values into the form. A unit not edited here follows; an edit stays, and once
 * its saved value is one it may replace, it is based on that. Gives the units both sides changed.
 * Each is compared as it was given, because taking one of the order's choices can take them all.
 */
export function mergeSaved(
  draft: SettingsDraft,
  saved: Held,
  { units, permitted, logoFor }: MergeRules,
): { draft: SettingsDraft; conflicts: Unit[] } {
  const conflicts: Unit[] = []
  const { values, base } = draft
  let next = draft
  for (const unit of units) {
    const based = withUnit(unit, next.base, saved, values)
    const kept = without(next.kept, unit)
    const pending = logoWaitsFor(unit, values, logoFor)
    const same = comparing(unit, values)
    const standing = valueStanding({ base, value: values }, saved, { same, pending })
    if (standing === 'untouched') {
      next = { values: withUnit(unit, next.values, saved), base: based, kept }
    } else if (standing === 'agreed') {
      next = { values: next.values, base: based, kept }
    } else if (standing === 'clash') {
      const merged = mergedRecord(unit, draft, saved, pending)
      const mine = merged ? withUnit(unit, next.values, merged.values) : next.values
      if (merged && !merged.clash) {
        next = { values: mine, base: based, kept }
        continue
      }
      conflicts.push(unit)
      if (permitted.has(unit)) {
        const permission = { draft: mine, before: merged?.before ?? base }
        next = { values: mine, base: based, kept: { ...kept, [unit]: permission } }
      }
    }
  }
  const refused = ORDER_UNITS.some((unit) => conflicts.includes(unit) && !permitted.has(unit))
  next = { ...next, base: refused ? withoutFirstOrder(next.base, base) : next.base }
  return { draft: units.includes('supplier') ? withOtherRecords(next, saved) : next, conflicts }
}

/** New records no unit names, such as one a Part names, are shown and compared as saved. */
function withOtherRecords({ values, base, kept }: SettingsDraft, saved: Held): SettingsDraft {
  const named = recordsNamed('supplier', values, base)
  recordsNamed('default_location', values, base).forEach((id) => named.add(id))
  const others = saved.drafts.filter(({ draft_id: id }) => !named.has(id))
  return {
    values: others.reduce((held, record) => withRecord(held, record.draft_id, record), values),
    base: {
      ...base,
      drafts: [...base.drafts.filter(({ draft_id: id }) => named.has(id)), ...others],
    },
    kept,
  }
}

/** Ends each permission, so its draft is compared with what the operator first saw again. */
export function withPermissionsEnded(draft: SettingsDraft): SettingsDraft {
  let { base } = draft
  for (const [unit, { draft: kept, before }] of permissions(draft)) {
    base = withUnit(unit, base, before, kept, draft.values)
  }
  return { ...draft, base, kept: {} }
}

const permissions = ({ kept }: SettingsDraft) => Object.entries(kept) as [Unit, Permission][]

/**
 * The form after the operator changed it, or a logo's upload failed. A permission lasts while its
 * draft does: put back, the field shows the saved value, and changed to anything else, it may
 * replace that no longer. With nothing left unsaved it isn't needed.
 */
export function afterChange(draft: SettingsDraft, logoFor?: string | null): SettingsDraft {
  let next = draft
  for (const [unit, permission] of permissions(draft)) {
    const { draft: allowed, before } = permission
    const { values, base } = next
    const same = comparing(unit, values)
    const pending = logoWaitsFor(unit, values, logoFor)
    const kept = without(next.kept, unit)
    if (!pending && same(values, base)) {
      next = { values, base, kept }
      continue
    }
    const standing = permissionStanding(values, permission, { same, pending })
    if (standing === 'lasts') {
      continue
    }
    next =
      standing === 'put back'
        ? { values: withUnit(unit, values, base, allowed), base, kept }
        : { values, base: withUnit(unit, base, before, allowed, values), kept }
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

/** The form once its own save of the settings is confirmed as `saved`. */
export function afterSave(
  draft: SettingsDraft,
  change: Pick<CaptureBatchSettingsChangeDto, 'settings' | 'drafts'>,
  saved: Held,
): SettingsDraft {
  const sent = unitsSent(change)
  const sentValues = Object.entries(change.settings).map(([name, edit]) => [name, edit.value])
  let base: Held = {
    ...draft.base,
    settings: { ...draft.base.settings, ...Object.fromEntries(sentValues) } as BatchSettings,
  }
  for (const { draft_id: id, kind, value } of change.drafts) {
    const record = value ? ({ draft_id: id, kind, value } as CaptureReferenceDraftDto) : undefined
    base = withRecord(base, id, record)
  }
  const merged = mergeSaved({ ...draft, base }, saved, { units: SETTINGS_UNITS, permitted: sent })
  let { kept } = merged.draft
  sent.forEach((unit) => {
    kept = without(kept, unit)
  })
  return { ...merged.draft, kept }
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
  return { values, base: waiting ? withoutFirstOrder(base, draft.base) : base, kept }
}

/** The form once its own save of the instructions is confirmed. */
export const afterInstructions = (draft: SettingsDraft, text: string): SettingsDraft => ({
  ...draft,
  base: { ...draft.base, instructions: text },
  kept: without(draft.kept, 'instructions'),
})

type Logo = Extract<CaptureReferenceDraftDto, { kind: 'company' }>['value']['logo']

/** The form with an uploaded logo on its new supplier, which a permission for that one covers. */
export function withLogo({ values, base, kept }: SettingsDraft, id: string, logo: Logo) {
  const attached = (held: Held): Held => ({
    ...held,
    drafts: held.drafts.map((draft) =>
      draft.draft_id === id && draft.kind === 'company'
        ? { ...draft, value: { ...draft.value, logo } }
        : draft,
    ),
  })

  const { supplier } = kept
  return {
    values: attached(values),
    base,
    kept: supplier ? { ...kept, supplier: { ...supplier, draft: attached(supplier.draft) } } : kept,
  }
}
