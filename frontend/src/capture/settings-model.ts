import {
  StockDetailError,
  effectiveSettingsIntent,
  normaliseStockTags,
  packagingFits,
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
import { tagsFromText } from '#/records/stock-details'

/** The batch's stock defaults as text; an empty field is unset. */
export type StockDefaultValues = {
  batch: string
  tags: string
  packaging: string
  seal: string
  currency: string
  /** The batch has saved stock defaults, so every save sends them, even all empty. */
  saved: boolean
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
    saved: Object.keys(batch.stock?.defaults ?? {}).length > 0,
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

/** Why the stock defaults can't be saved yet, or null. */
export function stockDefaultsProblem(values: StockDefaultValues) {
  try {
    normaliseStockTags(tagsFromText(values.tags))
  } catch (error) {
    if (error instanceof StockDetailError) {
      return 'An NSN tag needs all 13 digits, such as NSN 5961-00-123-4567.'
    }
    throw error
  }
  const kind = values.packaging.trim()
  if (!kind && values.seal) {
    return 'Add the packaging before its seal.'
  }
  if (kind && !packagingFits({ kind, ...(values.seal ? { seal: values.seal as never } : {}) })) {
    return 'Packaging and its seal fit InvenTree’s 50 characters.'
  }
  const currency = values.currency.trim()
  if (currency && !/^[A-Za-z]{3}$/u.test(currency)) {
    return 'A currency is a three-letter code, such as AUD.'
  }
  return null
}

/** Every stock default, once the batch has any; omitted while it has none and none is typed. */
function stockDefaultsChange(values: StockDefaultValues): CaptureStockDefaultsDto | undefined {
  const batch = values.batch.trim()
  const tags = tagsFromText(values.tags)
  const kind = values.packaging.trim()
  const currency = values.currency.trim().toUpperCase()
  if (!values.saved && !batch && !tags.length && !kind && !currency) {
    return undefined
  }
  const packaging: StockPackagingDto = {
    kind,
    ...(values.seal ? { seal: values.seal as StockPackagingDto['seal'] } : {}),
  }
  return {
    batch: batch ? { mode: 'set', value: batch } : UNSET,
    tags: tags.length ? { mode: 'set', value: normaliseStockTags(tags) } : UNSET,
    packaging: kind ? { mode: 'set', value: packaging } : UNSET,
    currency: currency ? { mode: 'set', value: currency } : UNSET,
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
 * The complete-state autosave command, or null when local input is not valid yet. It is a deep
 * copy: form state is mutated in place, and a queued request must stay frozen.
 */
export function settingsChange(values: SettingsValues): CaptureBatchSettingsChangeDto | null {
  if (stockDefaultsProblem(values.stock)) {
    return null
  }
  const stock = stockDefaultsChange(values.stock)
  const change: CaptureBatchSettingsChangeDto = structuredClone({
    kind: 'batch_settings',
    title: values.title,
    default_location: values.defaultLocation,
    intent: values.intent,
    notes: { batch: noteText(values.batchNote), order: noteText(values.orderNote) },
    drafts: activeDrafts(values),
    ...(stock ? { stock_defaults: stock } : {}),
  })
  try {
    // The queue supplies the real revision when it sends; validation only checks the change.
    validate('CaptureEdit', { expected_revision: '1', change })
    return change
  } catch {
    return null
  }
}

export function referenceLabel(batch: Snapshot, observationId: string) {
  return batch.observations.find((item) => item.id === observationId)?.label ?? 'Selected record'
}
