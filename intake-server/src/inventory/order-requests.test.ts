import { assert, describe, test } from 'vitest'
import {
  orderReadPath,
  requireLinkedStock,
  requireOrderCreate,
  requireReceive,
  type OrderCreateKind,
  type OrderRead,
  type ReadChecks,
} from './order-requests.ts'

const CHECKS: ReadChecks = {
  isPk: (value): value is string => typeof value === 'string' && /^[1-9][0-9]*$/.test(value),
  isSearchText: (value): value is string => typeof value === 'string' && value !== '',
  validPage: ({ limit, offset }) => limit === 100 && offset === 0,
}
const PAGE = { limit: 100, offset: 0 }
const TAG = `bench-order-${'0a'.repeat(12)}`
const KEY = 'bi1:own'
const ORDER = {
  supplier: '4',
  description: 'Bench Intake: March & April',
  supplier_reference: 'SO <1001',
  creation_date: '2026-11-30',
  order_currency: 'AUD',
  tags: [TAG],
}
const LINE = {
  order: '7',
  part: '5',
  quantity: '2.5',
  reference: `bench-line-${'1b'.repeat(16)}`,
  merge_items: false,
  auto_pricing: false,
  purchase_price: '0.25',
  purchase_price_currency: 'AUD',
}
const NOTE = {
  model_type: 'purchaseorder',
  model_id: 7,
  title: 'Order notes',
  content: '<p>Paid</p>',
}
const ITEM = {
  line_item: '9',
  quantity: '2',
  location: '3',
  barcode: KEY,
  status: 10,
  batch_code: '9402',
  packaging: 'Tube',
}
const without = (value: object, ...names: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !names.includes(key)))

describe('order-requests', () => {
  function create(kind: OrderCreateKind, body: unknown) {
    requireOrderCreate(kind, JSON.stringify(body), CHECKS)
  }

  /** Each change to a valid body is refused, as is each required field left out. */
  function refusesEach(kind: OrderCreateKind, body: object, changes: object[], required: string[]) {
    const bodies = [
      ...changes.map((change) => ({ ...body, ...change })),
      ...required.map((name) => without(body, name)),
      [body],
      null,
      'text',
    ]
    for (const each of bodies) {
      assert.throws(() => create(kind, each), 'order_send_refused', JSON.stringify(each))
    }
    assert.throws(() => requireOrderCreate(kind, 'not json', CHECKS), 'order_send_refused')
  }

  test('another setting, a tag the app did not make, or an open read has no path', () => {
    const refused = [
      { kind: 'get_order', pk: '0' },
      { kind: 'get_order', pk: '7/../8' },
      { kind: 'get_order', pk: '7', tags: 'true' },
      { kind: 'list_tagged_orders', tag: 'someone-else', ...PAGE },
      { kind: 'list_tagged_orders', tag: TAG.toUpperCase(), ...PAGE },
      { kind: 'list_tagged_orders', tag: [TAG], ...PAGE },
      { kind: 'list_tagged_orders', tag: TAG },
      { kind: 'list_tagged_orders', tag: TAG, limit: 101, offset: 0 },
      { kind: 'search_supplier_orders', supplier: '4', ...PAGE },
      { kind: 'search_supplier_orders', search: 'SO', ...PAGE },
      { kind: 'list_order_lines', ...PAGE },
      { kind: 'list_order_lines', order: '7', part: '5', ...PAGE },
      { kind: 'get_order_setting', setting: 'INVENTREE_BASE_URL' },
      { kind: 'list_orders', ...PAGE },
      null,
    ] as unknown as OrderRead[]
    for (const read of refused) {
      assert.throws(() => orderReadPath(read, CHECKS), 'order_read_refused', JSON.stringify(read))
    }
    const lines = { kind: 'list_order_lines', order: '7', ...PAGE } as const
    assert.strictEqual(
      orderReadPath(lines, CHECKS),
      '/api/order/po-line/?order=7&limit=100&offset=0',
    )
  })

  test('only what an order, a line or a receive may leave out can be left out', () => {
    create('create_order', ORDER)
    create('create_order', without(ORDER, 'supplier_reference', 'creation_date', 'order_currency'))
    create('create_order_line', LINE)
    create('create_order_line', without(LINE, 'purchase_price', 'purchase_price_currency'))
    create('order_note', NOTE)
    for (const item of [ITEM, without(ITEM, 'status', 'batch_code', 'packaging')]) {
      requireReceive(JSON.stringify({ items: [item] }), CHECKS, (value) => value === KEY)
    }
  })

  test('an order with another tag, its own number, or text InvenTree would change is refused', () => {
    const changes = [
      { tags: [] },
      { tags: [TAG, 'other'] },
      { tags: ['other'] },
      { reference: 'PO-0001' },
      { status: 20 },
      { supplier: 4 },
      { supplier_reference: 'x'.repeat(65) },
      { supplier_reference: '<b>1</b>' },
      { supplier_reference: ' SO1' },
      { supplier_reference: '' },
      { description: 'R&amp;D' },
      { description: 'x'.repeat(251) },
      { creation_date: '2026-02-30' },
      { creation_date: '30/11/2026' },
      { order_currency: 'aud' },
    ]
    refusesEach('create_order', ORDER, changes, ['supplier', 'description', 'tags'])
  })

  test('a line that could merge, be priced by InvenTree or lose its key is refused', () => {
    const changes = [
      { merge_items: true },
      { auto_pricing: true },
      { reference: 'mine' },
      { quantity: '0' },
      { quantity: '0.00000' },
      { quantity: '1.123456' },
      { quantity: 2 },
      { purchase_price: '0.1234567' },
      { purchase_price: '-1' },
      { received: '1' },
    ]
    refusesEach('create_order_line', LINE, changes, Object.keys(LINE))
  })

  test('a note on another model, or with another title, is refused', () => {
    const changes = [
      { model_type: 'stockitem' },
      { model_id: '7' },
      { model_id: 0 },
      { title: 'Import notes' },
      { content: '' },
      { primary: true },
    ]
    refusesEach('order_note', NOTE, changes, Object.keys(NOTE))
  })

  test('a receive without the lot’s own key, of two lines or with another field is refused', () => {
    const changes = [
      { barcode: 'X' },
      { barcode: null },
      { quantity: '0' },
      { status: '10' },
      { status: 20 },
      { packaging: 'x'.repeat(51) },
      { note: 'x' },
      { serial_numbers: '1' },
    ].map((change) => ({ items: [{ ...ITEM, ...change }] }))
    const bodies = [
      ...changes,
      ...['barcode', 'location', 'quantity', 'line_item'].map((name) => ({
        items: [without(ITEM, name)],
      })),
      { items: [ITEM, ITEM] },
      { items: [] },
      { items: ITEM },
      { items: [ITEM], location: '3' },
      {},
    ]
    for (const body of bodies) {
      const bytes = JSON.stringify(body)
      assert.throws(
        () => requireReceive(bytes, CHECKS, (value) => value === KEY),
        'order_send_refused',
        bytes,
      )
    }
  })

  test('stock names its order, and counts pieces whenever it names a supplier part', () => {
    const stock = { part: '1', quantity: '100', location: '3' }
    for (const more of [
      {},
      { purchase_order: '7' },
      { purchase_order: '7', supplier_part: '5', use_pack_size: false },
    ]) {
      requireLinkedStock({ ...stock, ...more }, CHECKS)
    }
    for (const more of [
      { purchase_order: 7 },
      { purchase_order: '0' },
      { supplier_part: '5', use_pack_size: false },
      { purchase_order: '7', supplier_part: '5' },
      { purchase_order: '7', supplier_part: '5', use_pack_size: true },
      { purchase_order: '7', use_pack_size: false },
    ]) {
      assert.throws(
        () => requireLinkedStock({ ...stock, ...more }, CHECKS),
        'stock_create_fields_refused',
        JSON.stringify(more),
      )
    }
  })
})
