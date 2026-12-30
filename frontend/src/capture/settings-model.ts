import {
  ORDER_NUMBER_MAX_CHARACTERS,
  STOCK_DEFAULT_FIELDS,
  effectiveSettingsIntent,
  sameSelection,
  stockDefaults,
  storedText,
  validate,
  type CaptureBatchSettingsChangeDto,
  type CaptureStockDefaultsDto,
  type StockDefaultField,
  type StockDefaultSelections,
  type StockPackagingDto,
  type CaptureDefaultLocationSettingDto,
  type CaptureReferenceDraftDto,
  type CaptureSettingsIntentDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import type { Snapshot } from './types'
import {
  CHANGED_SINCE,
  CURRENCY_FORMAT,
  batchProblem,
  currencyProblem,
  stockSelectionText,
  storedPackaging,
  storedTags,
  type StockConflict,
} from '#/records/stock-details'

/** The batch's stock defaults as text; an empty field is unset. */
export type StockDefaultValues = {
  batch: string
  tags: string
  packaging: string
  seal: string
  currency: string
}

export type SettingsValues = {
  title: string
  batchNote: string | null
  orderNote: string | null
  defaultLocation: CaptureDefaultLocationSettingDto
  intent: CaptureSettingsIntentDto
  drafts: CaptureReferenceDraftDto[]
  stock: StockDefaultValues
  /**
   * The stock defaults as saved when the fields last took them: on load, on following a newer
   * save and on each acknowledged save. A save sends it as their base, so the server refuses to
   * change a default saved by someone else since.
   */
  stockBase: StockDefaultSelections
}

function note(batch: Snapshot, scope: 'batch' | 'order') {
  return batch.setting_notes.find((record) => record.scope === scope)?.text ?? null
}

type Selection = { mode: string; value?: unknown }

/** The stock defaults as the fields show them; an empty field is unset. */
function stockDefaultValues(defaults: StockDefaultSelections): StockDefaultValues {
  const set = <T>(selection: Selection) =>
    selection.mode === 'set' ? (selection.value as T) : undefined

  const packaging = set<StockPackagingDto>(defaults.packaging)
  return {
    batch: set<string>(defaults.batch) ?? '',
    tags: (set<string[]>(defaults.tags) ?? []).join(', '),
    packaging: packaging?.kind ?? '',
    seal: packaging?.seal ?? '',
    currency: set<string>(defaults.currency) ?? '',
  }
}

/** The fields of a stock default as they show a saved value, for taking it in place of a draft. */
export function stockDefaultFields(
  field: StockDefaultField,
  selection: Selection,
): Partial<StockDefaultValues> {
  const shown = stockDefaultValues({
    ...stockDefaults({ defaults: {}, lots: [] }),
    [field]: selection,
  })
  return field === 'packaging'
    ? { packaging: shown.packaging, seal: shown.seal }
    : { [field]: shown[field] }
}

export function settingsValues(batch: Snapshot): SettingsValues {
  const draftLocation = batch.settings_intent?.default_location_draft
  const location = batch.defaults.location
  return {
    title: batch.title,
    batchNote: note(batch, 'batch'),
    orderNote: note(batch, 'order'),
    defaultLocation: draftLocation
      ? { mode: 'draft', draft_id: draftLocation }
      : location.mode === 'set'
        ? location.value.model === 'location'
          ? { mode: 'set', value: { ...location.value, model: 'location' } }
          : { mode: 'unknown' }
        : location.mode === 'inherit'
          ? { mode: 'unset' }
          : location,
    intent: effectiveSettingsIntent(batch),
    drafts: batch.reference_drafts.map(
      ({ draft_id, kind, value }) => ({ draft_id, kind, value }) as CaptureReferenceDraftDto,
    ),
    stock: stockDefaultValues(stockDefaults(batch.stock)),
    stockBase: stockDefaults(batch.stock),
  }
}

const UNSET = { mode: 'unset' } as const

type Stored = {
  defaults: CaptureStockDefaultsDto
}

/** The stock defaults as Batch settings send them, every one, or why the server won't take them. */
function storedDefaults(values: StockDefaultValues): Stored | { problem: string } {
  const batch = values.batch.trim()
  const badBatch = batchProblem(batch)
  if (badBatch) {
    return { problem: badBatch }
  }
  const tags = storedTags(values.tags)
  if ('problem' in tags) {
    return tags
  }
  const packaging = storedPackaging(values.packaging, values.seal)
  if ('problem' in packaging) {
    return packaging
  }
  const currency = values.currency.trim().toUpperCase()
  if (currency && !/^[A-Z]{3}$/u.test(currency)) {
    return { problem: CURRENCY_FORMAT }
  }
  // Unchanged defaults write nothing, so sending all of them each save costs nothing.
  return {
    defaults: {
      batch: batch ? { mode: 'set', value: batch } : UNSET,
      tags: tags.tags.length ? { mode: 'set', value: tags.tags } : UNSET,
      packaging: packaging.packaging ? { mode: 'set', value: packaging.packaging } : UNSET,
      currency: currency ? { mode: 'set', value: currency } : UNSET,
    },
  }
}

/** Whether the operator changed a default's fields from the value they last took. */
function touchedDefault(
  values: SettingsValues,
  field: StockDefaultField,
  stored: ReturnType<typeof storedDefaults>,
) {
  const shown = stockDefaultFields(field, values.stockBase[field])
  const sameText = Object.entries(shown).every(
    ([key, text]) => values.stock[key as keyof StockDefaultValues] === text,
  )
  if (sameText) {
    return false
  }
  // An invalid draft can't be compared, so it counts as changed until corrected.
  return 'problem' in stored || !sameSelection(stored.defaults[field]!, values.stockBase[field])
}

/**
 * The defaults saved by someone else since the fields took them, which the operator changed too.
 * Nothing is sent until the operator keeps their value or takes the saved one for each.
 */
export function stockDefaultConflicts(
  values: SettingsValues,
  batch: Snapshot,
): StockConflict<StockDefaultField>[] {
  const saved = stockDefaults(batch.stock)
  const stored = storedDefaults(values.stock)
  const conflicts: StockConflict<StockDefaultField>[] = []
  for (const field of STOCK_DEFAULT_FIELDS) {
    const changedSince = !sameSelection(values.stockBase[field], saved[field])
    const differs = 'problem' in stored || !sameSelection(stored.defaults[field]!, saved[field])
    if (changedSince && differs && touchedDefault(values, field, stored)) {
      conflicts.push({ field, now: stockSelectionText(field, saved[field]) })
    }
  }
  return conflicts
}

/**
 * The values with each default the operator left alone, or changed alike, following one saved
 * since, field and base, or null when none was. A save then keeps it rather than undoing it.
 */
export function followedStockDefaults(
  values: SettingsValues,
  batch: Snapshot,
): SettingsValues | null {
  const saved = stockDefaults(batch.stock)
  const stored = storedDefaults(values.stock)
  let next: SettingsValues | null = null
  for (const field of STOCK_DEFAULT_FIELDS) {
    const alike = !('problem' in stored) && sameSelection(stored.defaults[field]!, saved[field])
    if (
      sameSelection(values.stockBase[field], saved[field]) ||
      (!alike && touchedDefault(values, field, stored))
    ) {
      continue
    }
    next ??= { ...values, stock: { ...values.stock }, stockBase: { ...values.stockBase } }
    Object.assign(next.stock, stockDefaultFields(field, saved[field]))
    Object.assign(next.stockBase, { [field]: saved[field] })
  }
  return next
}

/**
 * Why the stock defaults can't be saved yet, or null: a value the server refuses, a default saved
 * since the fields took it, or a cleared default currency an active lot's price still relies on.
 */
export function stockDefaultsProblem(values: SettingsValues, batch: Snapshot) {
  const stored = storedDefaults(values.stock)
  if ('problem' in stored) {
    return stored.problem
  }
  if (stockDefaultConflicts(values, batch).length) {
    return CHANGED_SINCE
  }
  const details = { defaults: stored.defaults, lots: batch.stock.lots }
  return currencyProblem(batch, details)
}

/** An order number as it reaches InvenTree, or null for none. */
const orderNumber = ({ order }: CaptureSettingsIntentDto) =>
  order.reference.mode === 'manual' ? storedText(order.reference.value) || null : null

/** Why the order's number or date can't be saved as entered, each said beside its field. */
export function orderProblems({ intent }: SettingsValues, batch: Snapshot) {
  const { reference, purchase_date: date } = intent.order
  const problems: { number?: string; date?: string } = {}
  const number = orderNumber(intent)
  const length = [...(number ?? '')].length
  if (reference.mode === 'manual' && number === null) {
    problems.number = 'Enter the order number, or choose Auto or None.'
  } else if (
    length > ORDER_NUMBER_MAX_CHARACTERS &&
    number !== orderNumber(effectiveSettingsIntent(batch))
  ) {
    problems.number = `InvenTree keeps ${ORDER_NUMBER_MAX_CHARACTERS} characters of an order number, and this has ${length}.`
  }
  if (date.mode === 'manual' && !date.value) {
    problems.date = 'Enter the purchase date, or choose Auto or None.'
  }
  return problems
}

/** Whether the batch names no supplier, which an order can't be made without. */
export const supplierUnset = ({ supplier }: CaptureSettingsIntentDto) =>
  supplier.absent || supplier.selection.mode === 'unset'

/** Turns the order on or off. Turned on anew it is another order, as the last may have ended. */
export function withOrder(
  values: SettingsValues,
  enabled: boolean,
  batch: Snapshot,
  /** No round adds to the saved order any more. */
  spent: boolean,
): CaptureSettingsIntentDto {
  const { intent } = values
  const { purchase_order: saved, order: savedFields } = effectiveSettingsIntent(batch)
  const kept = intent.purchase_order ?? { receiving: 'receive', missing_sku: 'link' }
  // Turning back on what was never saved as off goes on with the same order.
  const draftId = saved?.enabled && !spent ? saved.draft_id : crypto.randomUUID()
  // Turned off, the fields are hidden, so one that can't be saved would hold every setting back.
  const problems = enabled ? {} : orderProblems(values, batch)
  return {
    ...intent,
    order: {
      reference: problems.number ? savedFields.reference : intent.order.reference,
      purchase_date: problems.date ? savedFields.purchase_date : intent.order.purchase_date,
    },
    purchase_order: {
      ...kept,
      draft_id: enabled ? draftId : (intent.purchase_order?.draft_id ?? draftId),
      enabled,
    },
  }
}

/** The new supplier the settings name, with what was entered of it. */
function supplierDraft({ intent, drafts }: SettingsValues) {
  const { selection } = intent.supplier
  return selection.mode === 'draft'
    ? drafts.find((draft) => draft.draft_id === selection.draft_id)
    : undefined
}

const orderMadeWith = (values: SettingsValues) =>
  canonical({
    supplier: values.intent.supplier,
    draft: supplierDraft(values) ?? null,
    order: values.intent.order,
  })

/** Whether anything an order is made with was changed here and isn't saved. */
export const changesOrder = (values: SettingsValues, batch: Snapshot) =>
  orderMadeWith(values) !== orderMadeWith(settingsValues(batch))

/** Puts back the settings named, of those an order is made with, as they are saved. */
export function withSavedOrder(
  { intent, drafts }: SettingsValues,
  batch: Snapshot,
  fields: { supplier: boolean; order_number: boolean; purchase_date: boolean },
): Pick<SettingsValues, 'intent' | 'drafts'> {
  const saved = settingsValues(batch)
  const draft = fields.supplier ? supplierDraft(saved) : undefined
  // In its own place, since the queue takes another order of drafts for a change.
  const known = drafts.some((entry) => entry.draft_id === draft?.draft_id)
  const { reference, purchase_date: date } = saved.intent.order
  return {
    intent: {
      ...intent,
      supplier: fields.supplier ? saved.intent.supplier : intent.supplier,
      order: {
        reference: fields.order_number ? reference : intent.order.reference,
        purchase_date: fields.purchase_date ? date : intent.order.purchase_date,
      },
    },
    drafts: known
      ? drafts.map((entry) => (entry.draft_id === draft?.draft_id ? draft : entry))
      : [...drafts, ...(draft ? [draft] : [])],
  }
}

/**
 * The settings a save queues: the change without its stock defaults' base. The base is added as
 * it is sent, because a save acknowledged between queueing and sending moves it on, and a queued
 * draft is compared with the saved one by its values alone.
 */
export type SettingsPayload = Omit<CaptureBatchSettingsChangeDto, 'stock_defaults'> & {
  stock_defaults: CaptureStockDefaultsDto
}

export function withStockBase(
  payload: SettingsPayload,
  base: StockDefaultSelections,
): CaptureBatchSettingsChangeDto {
  return { ...payload, stock_defaults: { ...payload.stock_defaults, base } }
}

/** Blank text means no current note; a cleared note becomes a Remove tombstone. */
const noteText = (value: string | null) => (value && value.trim() ? value : null)

/** Drafts not referenced by a current selection are omitted, which retires them server-side. */
function activeDrafts(values: SettingsValues) {
  const used = new Set<string>()
  if (values.defaultLocation.mode === 'draft') {
    used.add(values.defaultLocation.draft_id)
  }
  if (values.intent.supplier.selection.mode === 'draft') {
    used.add(values.intent.supplier.selection.draft_id)
  }
  return values.drafts.filter((draft) => used.has(draft.draft_id))
}

/**
 * The complete-state autosave command, or null when local input is not valid yet. It is a deep
 * copy: form state is mutated in place, and a queued request must stay frozen.
 */
export function settingsChange(values: SettingsValues, batch: Snapshot): SettingsPayload | null {
  const stock = storedDefaults(values.stock)
  const order = orderProblems(values, batch)
  if ('problem' in stock || stockDefaultsProblem(values, batch) || order.number || order.date) {
    return null
  }
  const change: CaptureBatchSettingsChangeDto = structuredClone({
    kind: 'batch_settings',
    title: values.title,
    default_location: values.defaultLocation,
    intent: values.intent,
    notes: { batch: noteText(values.batchNote), order: noteText(values.orderNote) },
    drafts: activeDrafts(values),
    stock_defaults: { ...stock.defaults, base: values.stockBase },
  })
  try {
    // The queue supplies the real revision when it sends; validation only checks the change.
    validate('CaptureEdit', { expected_revision: '1', change })
    return { ...change, stock_defaults: stock.defaults }
  } catch {
    return null
  }
}

/**
 * Why the settings can't be saved as entered, when no field says so itself: the stock defaults
 * show their own problem, and the title and the order's fields theirs, so this covers any other value the contract refuses.
 */
export function unsavableSettings(values: SettingsValues, batch: Snapshot) {
  const order = orderProblems(values, batch)
  // The order's fields show only while it is on.
  const saidThere = values.intent.purchase_order?.enabled && (order.number || order.date)
  if (!values.title.trim() || stockDefaultsProblem(values, batch) || saidThere) {
    return null
  }
  return settingsChange(values, batch)
    ? null
    : 'These settings can’t be saved as entered, so nothing was sent. Check each value.'
}

type Settings = Omit<SettingsValues, 'stock' | 'stockBase'>

/** What a save sent, as the fields hold it. */
const savedSettings = (sent: SettingsPayload): Settings => ({
  title: sent.title,
  batchNote: sent.notes.batch,
  orderNote: sent.notes.order,
  defaultLocation: sent.default_location,
  intent: sent.intent,
  drafts: sent.drafts,
})

type Choice = SettingsValues['defaultLocation'] | CaptureSettingsIntentDto['supplier']['selection']

const draftOf = ({ drafts }: Settings, choice: Choice) =>
  (choice.mode === 'draft' && drafts.find((draft) => draft.draft_id === choice.draft_id)) || null

function putDraft(into: Settings, draft: CaptureReferenceDraftDto) {
  // In its own place, since the queue takes another order of drafts for a change.
  const at = into.drafts.findIndex((item) => item.draft_id === draft.draft_id)
  into.drafts.splice(at < 0 ? into.drafts.length : at, 1, draft)
}

/**
 * The operator's new record over the newer batch's: each field they left alone is the newer one,
 * but only of the same name, so a description or logo never lands on another company or place.
 */
function draftOver(
  own: CaptureReferenceDraftDto,
  before: CaptureReferenceDraftDto | null,
  newer: CaptureReferenceDraftDto | null,
) {
  if (!before || newer?.draft_id !== own.draft_id || newer.value.name !== own.value.name) {
    return own
  }
  const was: Record<string, unknown> = before.value
  const changed = Object.entries(own.value).filter(
    ([key, value]) => canonical(value) !== canonical(was[key]),
  )
  return {
    ...newer,
    value: { ...newer.value, ...Object.fromEntries(changed) },
  } as CaptureReferenceDraftDto
}

type Setting = {
  of: (from: Settings) => unknown
  put: (into: Settings, from: Settings, before: Settings) => void
}

/** A record chosen or described as new. The choice stays whole, as half of each is neither's. */
const recordSetting = <C>(
  choice: (from: Settings) => C,
  selection: (choice: C) => Choice,
  choose: (into: Settings, choice: C) => void,
): Setting => {
  const draft = (from: Settings) => draftOf(from, selection(choice(from)))

  return {
    of: (from) => [choice(from), draft(from)],
    put(into, from, before) {
      const own = draft(from)
      const newer = draft(into)
      const chosen = canonical(choice(from)) !== canonical(choice(before))
      if (chosen || newer?.draft_id !== own?.draft_id) {
        choose(into, choice(from))
      }
      if (own) {
        putDraft(into, draftOver(own, draftOf(before, selection(choice(from))), newer))
      }
    },
  }
}

/** Each setting that changes on its own: what tells it apart, and how to carry it over. */
const SETTINGS: Setting[] = [
  { of: ({ title }) => title, put: (into, { title }) => Object.assign(into, { title }) },
  {
    of: ({ batchNote }) => noteText(batchNote),
    put: (into, { batchNote }) => Object.assign(into, { batchNote }),
  },
  {
    of: ({ orderNote }) => noteText(orderNote),
    put: (into, { orderNote }) => Object.assign(into, { orderNote }),
  },
  recordSetting(
    ({ defaultLocation }) => defaultLocation,
    (location) => location,
    (into, defaultLocation) => Object.assign(into, { defaultLocation }),
  ),
  recordSetting(
    ({ intent }) => intent.supplier,
    ({ selection }) => selection,
    (into, supplier) => Object.assign(into.intent, { supplier }),
  ),
  {
    of: ({ intent }) => intent.order.reference,
    put: (into, { intent }) =>
      Object.assign(into.intent.order, { reference: intent.order.reference }),
  },
  {
    of: ({ intent }) => intent.order.purchase_date,
    put: (into, { intent }) =>
      Object.assign(into.intent.order, { purchase_date: intent.order.purchase_date }),
  },
  ...(['manual', 'auto'] as const).map((key) => ({
    of: ({ intent }: Settings) => intent.shared_tags[key],
    put: (into: Settings, { intent }: Settings) =>
      Object.assign(into.intent.shared_tags, { [key]: intent.shared_tags[key] }),
  })),
  // Turning an order on again names another, so the two go together.
  ...([['enabled', 'draft_id'], ['receiving'], ['missing_sku']] as const).map((keys) => ({
    of: ({ intent }: Settings) => keys.map((key) => intent.purchase_order?.[key] ?? null),
    put: (into: Settings, { intent }: Settings) => {
      const own = intent.purchase_order!
      const { purchase_order: order = own } = into.intent
      into.intent.purchase_order = {
        ...order,
        ...Object.fromEntries(keys.map((key) => [key, own[key]])),
      }
    },
  })),
]

/**
 * The operator's changes over a newer batch: every setting still as `sent`, the save the fields
 * were last taken from, is the newer batch's. Stock defaults follow one by one instead.
 */
export function changedOver(
  values: SettingsValues,
  sent: SettingsPayload | null,
  batch: Snapshot,
): SettingsValues {
  if (!sent) {
    return values
  }
  const before = savedSettings(sent)
  const next = structuredClone(settingsValues(batch))
  // A draft no setting uses stays on offer.
  for (const draft of values.drafts) {
    if (!next.drafts.some((item) => item.draft_id === draft.draft_id)) {
      next.drafts.push(draft)
    }
  }
  for (const { of, put } of SETTINGS) {
    if (canonical(of(values)) !== canonical(of(before))) {
      put(next, values, before)
    }
  }
  return { ...next, stock: values.stock, stockBase: values.stockBase }
}

export function referenceLabel(batch: Snapshot, observationId: string) {
  return batch.observations.find((item) => item.id === observationId)?.label ?? 'Selected record'
}

/** The supplier as its picker names it, or nothing while none is chosen. */
export function supplierName(batch: Snapshot, { intent, drafts }: SettingsValues) {
  const { absent, selection } = intent.supplier
  if (absent) {
    return 'No supplier'
  }
  if (selection.mode === 'existing') {
    return referenceLabel(batch, selection.reference.observation_id)
  }
  return selection.mode === 'draft'
    ? drafts.find((draft) => draft.draft_id === selection.draft_id)?.value.name || undefined
    : undefined
}
