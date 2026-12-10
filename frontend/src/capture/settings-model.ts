import {
  effectiveSettingsIntent,
  stockDefaults,
  validate,
  type CaptureBatchSettingsChangeDto,
  type CaptureStockDefaultsDto,
  type StockPackagingDto,
  type CaptureDefaultLocationSettingDto,
  type CaptureReferenceDraftDto,
  type CaptureSettingsIntentDto,
} from '@invimport/contracts'
import type { Snapshot } from './types'
import {
  CURRENCY_FORMAT,
  batchProblem,
  currencyProblem,
  storedPackaging,
  storedTags,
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
}

function note(batch: Snapshot, scope: 'batch' | 'order') {
  return batch.setting_notes?.find((record) => record.scope === scope)?.text ?? null
}

function stockDefaultValues(batch: Snapshot): StockDefaultValues {
  const defaults = stockDefaults(batch.stock)

  const set = <T>(selection: { mode: string; value?: unknown }) =>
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
    drafts: (batch.reference_drafts ?? []).map(
      ({ draft_id, kind, value }) => ({ draft_id, kind, value }) as CaptureReferenceDraftDto,
    ),
    stock: stockDefaultValues(batch),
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

/**
 * Why the stock defaults can't be saved yet, or null: a value the server refuses, or a cleared
 * default currency an active lot's unit price still relies on.
 */
export function stockDefaultsProblem(values: StockDefaultValues, batch: Snapshot) {
  const stored = storedDefaults(values)
  if ('problem' in stored) {
    return stored.problem
  }
  const details = { defaults: stored.defaults, lots: batch.stock?.lots ?? [] }
  return currencyProblem(batch, details)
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
export function settingsChange(
  values: SettingsValues,
  batch: Snapshot,
): CaptureBatchSettingsChangeDto | null {
  const stock = storedDefaults(values.stock)
  if ('problem' in stock || stockDefaultsProblem(values.stock, batch)) {
    return null
  }
  const change: CaptureBatchSettingsChangeDto = structuredClone({
    kind: 'batch_settings',
    title: values.title,
    default_location: values.defaultLocation,
    intent: values.intent,
    notes: { batch: noteText(values.batchNote), order: noteText(values.orderNote) },
    drafts: activeDrafts(values),
    stock_defaults: stock.defaults,
  })
  try {
    // The queue supplies the real revision when it sends; validation only checks the change.
    validate('CaptureEdit', { expected_revision: '1', change })
    return change
  } catch {
    return null
  }
}

/**
 * Why the settings can't be saved as entered, when no field says so itself: the stock defaults
 * show their own problem and the title its own, so this covers any other value the contract refuses.
 */
export function unsavableSettings(values: SettingsValues, batch: Snapshot) {
  if (!values.title.trim() || stockDefaultsProblem(values.stock, batch)) {
    return null
  }
  return settingsChange(values, batch)
    ? null
    : 'These settings can’t be saved as entered, so nothing was sent. Check each value.'
}

export function referenceLabel(batch: Snapshot, observationId: string) {
  return batch.observations.find((item) => item.id === observationId)?.label ?? 'Selected record'
}
