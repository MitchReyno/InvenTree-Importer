import type { CaptureSnapshotDto } from '@invimport/contracts'
import { captureLot, captureSnapshot, testId } from '@invimport/contracts/testing'

export const ORDER_BATCH_DRAFT = testId('d', 1)
export const NEW_SUPPLIER = testId('d', 2)
const CONTEXT = testId('b', 1)
const OBSERVED = testId('d', 3)
export const SAVED = {
  version: '1',
  actor_id: testId('a', 1),
  created_at: '2026-12-01T00:00:00.000Z',
}

type Intent = NonNullable<CaptureSnapshotDto['settings_intent']>['value']

export const EXISTING_SUPPLIER = {
  absent: false,
  selection: {
    mode: 'existing',
    reference: { observation_id: OBSERVED, target_context_id: CONTEXT, model: 'company', pk: '72' },
  },
} as const satisfies Intent['supplier']
export const DRAFTED_SUPPLIER = {
  absent: false,
  selection: { mode: 'draft', draft_id: NEW_SUPPLIER },
} as const satisfies Intent['supplier']

/** A batch whose settings ask for an order from an existing supplier, but for `intent`. */
export function orderBatch(
  intent: Partial<Intent> = {},
  fields: Partial<CaptureSnapshotDto> = {},
): CaptureSnapshotDto {
  return captureSnapshot({
    title: 'Two bags',
    revision: '2',
    observations: [
      {
        id: OBSERVED,
        model: 'company',
        pk: '72',
        target_context_id: CONTEXT,
        label: 'Mouser',
        observed_at: SAVED.created_at,
      },
    ],
    settings_intent: {
      ...SAVED,
      default_location_draft: null,
      value: {
        supplier: EXISTING_SUPPLIER,
        order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
        shared_tags: { manual: [], auto: false },
        purchase_order: {
          enabled: true,
          draft_id: ORDER_BATCH_DRAFT,
          receiving: 'receive',
          missing_sku: 'ask',
        },
        ...intent,
      },
    },
    ...fields,
  })
}

/** Lot n of the batch, on its own Part. */
export const orderBatchLot = (n: number, fields: Parameters<typeof captureLot>[0] = {}) =>
  captureLot({
    id: testId('1', n),
    label: `Lot ${n}`,
    contribution_key: testId('2', n),
    part_subject_id: testId('3', n),
    ...fields,
  })

/** What lot n's own record says of its supplier. */
export const lotSupplier = (
  n: number,
  supplier: CaptureSnapshotDto['context'][number]['value']['supplier'],
): CaptureSnapshotDto['context'][number] => ({
  ...SAVED,
  id: testId('4', n),
  subject_id: testId('1', n),
  value: { supplier, purchase_date: { mode: 'inherit' }, tags: { mode: 'inherit' } },
})
