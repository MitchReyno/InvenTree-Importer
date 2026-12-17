import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import { validate } from '../../../src/index.ts'

const id = '00000000-0000-4000-8000-000000000001'
const run = {
  run_id: id,
  approval_id: id,
  preparation_id: id,
  batch_id: id,
  revision: '1',
  round_number: '1',
  state: 'settled_complete',
  effect_certainty: 'confirmed',
  confirmed_stock_ids: ['7101'],
  attributed_stock_ids: ['7101'],
  cancellation_requested: false,
  dispatch_state: 'finished',
  operations: [],
  cursor: { stream_id: id, sequence: '1' },
}

test('a run may carry when it was approved, and runs read before that stay valid', () => {
  validate('ManualRun', run)
  validate('ManualRun', { ...run, approved_at: '2026-11-08T09:42:00.000Z' })
  for (const approved_at of ['', 'yesterday', null]) {
    assert.throws(() => validate('ManualRun', { ...run, approved_at }))
  }
})

test('a run names its plan capability and where each stock line goes', () => {
  const operation = {
    operation_key: id,
    lot_id: id,
    lot_label: 'Packet A',
    quantity: '10',
    certainty: 'unknown',
    remote_pk: null,
    recovery_allowed: false,
  }
  validate('ManualRun', {
    ...run,
    capability: 'inventree-effects/1',
    operations: [{ ...operation, part_label: 'RES-0144 10k resistor', location_label: 'Drawer 3' }],
  })
  validate('ManualRun', { ...run, operations: [operation] })
  assert.throws(() => validate('ManualRun', { ...run, capability: 'inventree-effects/9' }))
  assert.throws(() =>
    validate('ManualRun', { ...run, operations: [{ ...operation, part_label: 7 }] }),
  )
})
