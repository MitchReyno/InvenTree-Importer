import { savedBatchSettings, settingsEdit } from '../batch-settings.ts'
import {
  CaptureBatchSettingsChange,
  effectiveSettingsIntent,
  type CaptureBatchSettingsChangeDto,
  type CaptureReferenceDraftDto,
  type CaptureSettingsIntentDto,
} from '../capture-intent.ts'
import { stockDefaults, type CaptureStockDefaultsDto } from '../capture-stock.ts'
import type { CaptureSnapshotDto } from '../capture.ts'
import { checkedPart } from './checked.ts'

/** Settings to change; the rest stay as the batch has them. */
export type SettingsOverrides = {
  title?: string
  /** Also takes a lot's reference to a location, whose model the type leaves open. */
  default_location?:
    | NonNullable<CaptureBatchSettingsChangeDto['settings']['default_location']>['value']
    | CaptureSnapshotDto['defaults']['location']
  intent?: CaptureSettingsIntentDto
  notes?: { batch: string | null; order: string | null }
  /** Every new record the settings use afterwards. */
  drafts?: readonly CaptureReferenceDraftDto[]
  /** Stock defaults to change; the rest are sent as the batch has them, with it as the base. */
  stock?: CaptureStockDefaultsDto
}

/** A save of the batch's settings as Batch settings sends one: what changed, and what it replaces. */
export function settingsSave(
  batch: CaptureSnapshotDto,
  overrides: SettingsOverrides = {},
): CaptureBatchSettingsChangeDto {
  const saved = savedBatchSettings(batch)
  const { stock, drafts = saved.drafts } = overrides
  const { supplier, order, shared_tags, purchase_order } =
    overrides.intent ?? effectiveSettingsIntent(batch)
  const base = stockDefaults(batch.stock)

  const next = {
    title: overrides.title ?? saved.settings.title,
    default_location: overrides.default_location ?? saved.settings.default_location,
    supplier,
    order_number: order.reference,
    purchase_date: order.purchase_date,
    shared_tags: shared_tags.manual,
    auto_tags: shared_tags.auto,
    purchase_order: purchase_order ?? null,
    batch_note: overrides.notes ? overrides.notes.batch : saved.settings.batch_note,
    order_note: overrides.notes ? overrides.notes.order : saved.settings.order_note,
  } as typeof saved.settings

  return checkedPart('CaptureBatchSettingsChange', CaptureBatchSettingsChange, {
    ...(settingsEdit(saved, { settings: next, drafts }) ?? {
      kind: 'batch_settings',
      settings: {},
      drafts: [],
    }),
    ...(stock && { stock_defaults: { ...base, ...stock, base } }),
  } as CaptureBatchSettingsChangeDto)
}
