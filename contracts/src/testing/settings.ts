import {
  CaptureBatchSettingsChange,
  effectiveSettingsIntent,
  type CaptureBatchSettingsChangeDto,
  type CaptureReferenceDraftDto,
} from '../capture-intent.ts'
import { stockDefaults, type CaptureStockDefaultsDto } from '../capture-stock.ts'
import type { CaptureSnapshotDto } from '../capture.ts'
import { checkedPart } from './checked.ts'

type Held = CaptureSnapshotDto['defaults']['location']
type SettingsOverrides = Partial<
  Omit<CaptureBatchSettingsChangeDto, 'kind' | 'default_location' | 'stock_defaults'>
> & {
  /** Also takes a lot's reference to a location, whose model the type leaves open. */
  default_location?: CaptureBatchSettingsChangeDto['default_location'] | Held
  /** Stock defaults to change; the rest are sent as the batch has them, with it as the base. */
  stock?: CaptureStockDefaultsDto
}

/**
 * A save of the batch's settings as Batch settings sends one: everything the batch holds, with
 * `overrides` in place of what they name.
 */
export function settingsSave(
  batch: CaptureSnapshotDto,
  { stock, ...overrides }: SettingsOverrides = {},
): CaptureBatchSettingsChangeDto {
  const draft = batch.settings_intent?.default_location_draft

  const note = (scope: 'batch' | 'order') =>
    batch.setting_notes.find((each) => each.scope === scope)?.text ?? null

  const base = stockDefaults(batch.stock)

  return checkedPart('CaptureBatchSettingsChange', CaptureBatchSettingsChange, {
    kind: 'batch_settings',
    title: batch.title,
    default_location: draft ? { mode: 'draft', draft_id: draft } : batch.defaults.location,
    intent: effectiveSettingsIntent(batch),
    notes: { batch: note('batch'), order: note('order') },
    drafts: batch.reference_drafts.map(
      ({ draft_id, kind, value }) => ({ draft_id, kind, value }) as CaptureReferenceDraftDto,
    ),
    ...overrides,
    ...(stock && { stock_defaults: { ...base, ...stock, base } }),
  } as CaptureBatchSettingsChangeDto)
}
