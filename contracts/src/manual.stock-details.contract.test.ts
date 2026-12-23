import { assert, test } from 'vitest'
import { validate } from './index.ts'

const id = '00000000-0000-4000-8000-000000000001'
const FULL = {
  batch: '9402',
  packaging: 'Tube, sealed',
  condition: 'unopened',
  notes: `Quantity is approximate.\n\n${'x'.repeat(8192)}`,
  price: { amount: '0.35', currency: 'AUD' },
  tags: ['NOS', 'nsn:5961-00-123-4567'],
  not_set: ['condition', 'notes'],
}
const effect = (stock_details?: unknown) => ({
  lot_id: id,
  lot_label: 'Packet A',
  part_label: 'Resistor',
  part_id: '29',
  quantity: '10',
  location_label: 'Bin 43',
  location_id: '43',
  contribution_key: id,
  barcode: 'bi1:x:y',
  ...(stock_details === undefined ? {} : { stock_details }),
})
const refuses = (details: unknown) =>
  assert.throws(() => validate('ManualEffect', effect(details)), undefined, undefined)

test('a stock line may carry every detail, some or none', () => {
  for (const details of [undefined, FULL, { batch: '9402' }, { not_set: ['tags'] }, {}]) {
    validate('ManualEffect', effect(details))
  }
})

test('a detail is refused when it is empty, too long, unknown or of the wrong type', () => {
  const wrong = [
    { batch: '' },
    { batch: 'x'.repeat(101) },
    { packaging: 'x'.repeat(51) },
    { packaging: { kind: 'Tube' } },
    { condition: 'fine' },
    { notes: 'x'.repeat(8192 + 27) },
    { price: { amount: '0.35' } },
    { price: { amount: 0.35, currency: 'AUD' } },
    { tags: Array.from({ length: 33 }, (_, index) => `tag ${index}`) },
    { not_set: [] },
    { not_set: ['serial'] },
    { status: '50' },
  ]
  for (const details of wrong) {
    refuses({ ...FULL, ...details })
  }
  refuses(null)
})

test('a tree’s stock item carries the same details', () => {
  const node = {
    key: 'stock:1',
    kind: 'stock_item',
    label: 'Packet A · 10',
    detail: null,
    state: 'new',
    parent_key: null,
    location_key: null,
    lot_id: id,
    part_subject_id: null,
  }
  validate('PreparationNode', node)
  validate('PreparationNode', { ...node, stock_details: FULL })
  assert.throws(() => validate('PreparationNode', { ...node, stock_details: { colour: 'red' } }))
})
