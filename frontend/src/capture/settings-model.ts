import {
  ORDER_NUMBER_MAX_CHARACTERS,
  STOCK_DEFAULT_FIELDS,
  effectiveSettingsIntent,
  sameSelection,
  savedBatchSettings,
  settingsEdit,
  stockDefaults,
  storedText,
  validate,
  type BatchSettingsState,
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
 * The values with each default the operator left alone following one saved since, field and
 * base, or null when none was. A save then keeps it rather than undoing it.
 */
export function followedStockDefaults(
  values: SettingsValues,
  batch: Snapshot,
): SettingsValues | null {
  const saved = stockDefaults(batch.stock)
  const stored = storedDefaults(values.stock)
  let next: SettingsValues | null = null
  for (const field of STOCK_DEFAULT_FIELDS) {
    if (
      sameSelection(values.stockBase[field], saved[field]) ||
      touchedDefault(values, field, stored)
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
 * The settings a save queues: all of them as the form holds them. What each replaces is added as it
 * is sent, because a save acknowledged between queueing and sending moves that on, and a queued
 * draft is compared with the saved one by its values alone.
 */
export type SettingsPayload = BatchSettingsState & { stock_defaults: CaptureStockDefaultsDto }

/** The save that takes the batch from what it stands on to these settings. */
export function settingsSave(
  { stock_defaults, ...next }: SettingsPayload,
  saved: Snapshot,
  stockBase: StockDefaultSelections,
): CaptureBatchSettingsChangeDto {
  const edit = settingsEdit(savedBatchSettings(saved), next)
  return {
    ...(edit ?? { kind: 'batch_settings', settings: {}, drafts: [] }),
    stock_defaults: { ...stock_defaults, base: stockBase },
  }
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
 * The settings to save, or null when local input is not valid yet. It is a deep copy: form state
 * is mutated in place, and a queued request must stay frozen.
 */
export function settingsChange(values: SettingsValues, batch: Snapshot): SettingsPayload | null {
  const stock = storedDefaults(values.stock)
  const order = orderProblems(values, batch)
  if ('problem' in stock || stockDefaultsProblem(values, batch) || order.number || order.date) {
    return null
  }
  const { supplier, order: made, shared_tags: tags, purchase_order } = values.intent
  const payload: SettingsPayload = structuredClone({
    settings: {
      title: values.title,
      default_location: values.defaultLocation,
      supplier,
      order_number: made.reference,
      purchase_date: made.purchase_date,
      shared_tags: tags.manual,
      auto_tags: tags.auto,
      purchase_order: purchase_order ?? null,
      batch_note: noteText(values.batchNote),
      order_note: noteText(values.orderNote),
    },
    drafts: activeDrafts(values),
    stock_defaults: stock.defaults,
  })
  try {
    // The queue supplies the real revision when it sends; validation only checks the change.
    const change = settingsSave(payload, batch, values.stockBase)
    validate('CaptureEdit', { expected_revision: '1', change })
    return payload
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
