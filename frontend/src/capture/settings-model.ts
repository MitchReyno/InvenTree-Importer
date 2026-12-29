import {
  STOCK_DEFAULT_FIELDS,
  effectiveSettingsIntent,
  sameSelection,
  stockDefaults,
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
  if ('problem' in stock || stockDefaultsProblem(values, batch)) {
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
 * show their own problem and the title its own, so this covers any other value the contract refuses.
 */
export function unsavableSettings(values: SettingsValues, batch: Snapshot) {
  if (!values.title.trim() || stockDefaultsProblem(values, batch)) {
    return null
  }
  return settingsChange(values, batch)
    ? null
    : 'These settings can’t be saved as entered, so nothing was sent. Check each value.'
}

export function referenceLabel(batch: Snapshot, observationId: string) {
  return batch.observations.find((item) => item.id === observationId)?.label ?? 'Selected record'
}
