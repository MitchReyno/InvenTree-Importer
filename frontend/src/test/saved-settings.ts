import {
  planStockDefaultsEdit,
  sameSaved,
  savedBatchSettings,
  settingsAfter,
  settingsIntent,
  stockDefaults,
  type CaptureBatchSettingsChangeDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'

const AT = '2026-11-03T00:00:00.000Z'

/**
 * The batch once the server takes a save of its settings, or the refusal it throws. As in
 * `applyBatchSettingsChange` (`intake-server/src/capture/capture.service.ts`) and
 * `applyBatchSettingsIntent` beside it, and for the stock defaults as in
 * `intake-server/src/capture/stock-details.service.ts`. It models no Part that names a new supplier,
 * which would keep one the settings stop using.
 */
export function savedSettings(
  batch: CaptureSnapshotDto,
  change: CaptureBatchSettingsChangeDto,
  version = (BigInt(batch.revision) + 1n).toString(),
): CaptureSnapshotDto {
  const next = settingsAfter(savedBatchSettings(batch), change)
  if ('changed' in next) {
    throw new IntakeRequestError(412, 'setting_changed', undefined, next.changed)
  }
  const stockEdit = change.stock_defaults
    ? planStockDefaultsEdit(stockDefaults(batch.stock), change.stock_defaults)
    : { write: {} }
  if ('changed' in stockEdit) {
    throw new IntakeRequestError(409, 'stock_field_changed', undefined, stockEdit.changed)
  }
  const { settings, drafts } = next
  const { default_location: location } = settings
  const written = { version, actor_id: batch.actor_id, created_at: AT }
  const defaults = Object.entries({ ...stockDefaults(batch.stock), ...stockEdit.write }).filter(
    ([, selection]) => selection.mode !== 'unset',
  )

  const note = (scope: 'batch' | 'order') => {
    const text = settings[`${scope}_note`]
    const had = batch.setting_notes.find((record) => record.scope === scope)
    if ((had?.text ?? null) === text) {
      return had ? [had] : []
    }
    return [{ scope, text, ...written }]
  }

  // Only what differs from the saved record gets a new version.
  const intent = {
    value: settingsIntent(settings),
    default_location_draft: location.mode === 'draft' ? location.draft_id : null,
  }
  const kept = batch.settings_intent
  const sameIntent =
    kept !== null &&
    sameSaved(kept.value, intent.value) &&
    kept.default_location_draft === intent.default_location_draft
  const draftRecords = drafts.map((draft) => {
    const had = batch.reference_drafts.find(({ draft_id }) => draft_id === draft.draft_id)
    return had && sameSaved(had.value, draft.value) ? had : { ...draft, ...written }
  })

  return {
    ...batch,
    title: settings.title,
    revision: version,
    defaults: {
      ...batch.defaults,
      location: location.mode === 'draft' ? { mode: 'unset' } : location,
    },
    settings_intent: sameIntent ? kept : { ...intent, ...written },
    setting_notes: [...note('batch'), ...note('order')],
    reference_drafts: draftRecords,
    stock: { ...batch.stock, defaults: Object.fromEntries(defaults) },
  }
}

/** The values a save changes, by name. */
export const changedValues = ({ settings }: CaptureBatchSettingsChangeDto) =>
  Object.fromEntries(Object.entries(settings).map(([name, edit]) => [name, edit.value]))
