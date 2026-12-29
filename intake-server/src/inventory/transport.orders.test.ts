import { assert, describe, expect, test } from 'vitest'
import { INVENTREE_UPLOAD_LIMIT_BYTES } from '@invimport/contracts/media'
import { useSystemClock } from '#test/support/clocks.ts'
import type { OrderRead } from './order-requests.ts'
import { inventoryTransport, type TargetProfile } from './transport.ts'

useSystemClock()

const SOURCE = '11111111-1111-4111-8111-111111111111'
const LOT = '22222222-2222-4222-8222-222222222222'
const OWNED = { kind: 'owned-disposable', origin: 'http://127.0.0.1:4399' }
const DESIGNATED = {
  kind: 'designated-inventree',
  origin: 'https://inventory.example',
  designatedOrigin: 'https://inventory.example',
}
const binding = { targetId: 'target', contextId: 'context', originalSourceKey: SOURCE }

function recording(effectsCapability: string) {
  const calls: string[] = []
  const profile = {
    targetId: 'target',
    contextId: 'context',
    ...(effectsCapability.startsWith('owned') ? OWNED : DESIGNATED),
    protectedOrigins: ['https://protected.invalid'],
    credential: 'synthetic-writer',
    effectsCapability,
  } as TargetProfile
  const transport = inventoryTransport(profile, async (url, init) => {
    const { pathname, search } = new URL(String(url))
    const body = typeof init?.body === 'string' ? ` ${init.body}` : ''
    calls.push(`${init?.method} ${pathname}${search}${body}`)
    return new Response('{}', { status: 200 })
  })
  return { calls, transport }
}

const TAG = `bench-order-${'0a'.repeat(12)}`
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
  barcode: `bi1:${SOURCE}:${LOT}`,
  status: 10,
  batch_code: '9402',
  packaging: 'Tube',
}
const FILE = 'multipart/form-data; boundary=bench-0a'
const without = (value: object, name: string) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== name))
const receive = (item: object) => JSON.stringify({ items: [item] })

describe('transport-orders', () => {
  test('an order, its lines and its settings are read at fixed paths', async () => {
    const { calls, transport } = recording('inventree-effects/1')
    const page = { limit: 100, offset: 0 }
    await transport.readOrders(binding, { kind: 'get_order', pk: '7' })
    await transport.readOrders(binding, { kind: 'list_tagged_orders', tag: TAG, ...page })
    await transport.readOrders(binding, {
      kind: 'search_supplier_orders',
      supplier: '4',
      search: 'SO 1&2',
      ...page,
    })
    await transport.readOrders(binding, { kind: 'list_order_lines', order: '7', ...page })
    await transport.readOrders(binding, {
      kind: 'get_order_setting',
      setting: 'PURCHASEORDER_AUTO_COMPLETE',
    })
    await transport.listNewestAttachments(binding, 'purchaseorder', '7')
    assert.deepEqual(calls, [
      'GET /api/order/po/7/',
      `GET /api/order/po/?tag_name=${TAG}&limit=100&offset=0`,
      'GET /api/order/po/?supplier=4&search=SO+1%262&limit=100&offset=0',
      'GET /api/order/po-line/?order=7&limit=100&offset=0',
      'GET /api/settings/global/PURCHASEORDER_AUTO_COMPLETE/',
      'GET /api/attachment/?model_type=purchaseorder&model_id=7' +
        '&ordering=-upload_date&limit=100&offset=0',
    ])
  })

  test('each send goes to its own path, and what it made is read back', async () => {
    for (const capability of ['owned-fake-effects/5', 'inventree-effects/2']) {
      const { calls, transport } = recording(capability)
      await transport.sendSupported(binding, 'create_order', JSON.stringify(ORDER))
      await transport.sendSupported(binding, 'create_order_line', JSON.stringify(LINE))
      await transport.sendSupported(binding, 'order_note', JSON.stringify(NOTE))
      await transport.sendOrderAction(binding, 'issue', '7', '{}')
      await transport.sendReceive(binding, '7', receive(ITEM))
      await transport.sendOrderAction(binding, 'complete', '7', '{}')
      await transport.sendOrderFile(binding, Buffer.from('zip'), FILE)
      await transport.readSupported(binding, 'create_order', '7')
      await transport.readSupported(binding, 'create_order_line', '9')
      await transport.readSupported(binding, 'order_note', '11')
      assert.deepEqual(calls, [
        `POST /api/order/po/ ${JSON.stringify(ORDER)}`,
        `POST /api/order/po-line/ ${JSON.stringify(LINE)}`,
        `POST /api/note/ ${JSON.stringify(NOTE)}`,
        'POST /api/order/po/7/issue/ {}',
        `POST /api/order/po/7/receive/ ${receive(ITEM)}`,
        'POST /api/order/po/7/complete/ {}',
        'POST /api/attachment/',
        'GET /api/order/po/7/',
        'GET /api/order/po-line/9/',
        'GET /api/note/11/',
      ])
    }
  })

  test('what the order rules refuse is refused unsent', async () => {
    const { calls, transport } = recording('owned-fake-effects/5')
    const page = { limit: 100, offset: 0 }
    const read = (operation: object, timeout?: number) =>
      transport.readOrders(binding, operation as OrderRead, timeout)
    const send = (kind: 'create_order' | 'create_order_line' | 'order_note', body: object) =>
      transport.sendSupported(binding, kind, JSON.stringify(body))
    const file = (body: Buffer, type: string) => transport.sendOrderFile(binding, body, type)
    const stock = { part: '1', quantity: '1', location: '3', supplier_part: '5' }
    const refused: Record<string, (() => Promise<unknown>)[]> = {
      order_read_refused: [
        () => read({ kind: 'get_order', pk: '0' }),
        () => read({ kind: 'list_order_lines', order: '7', limit: 101, offset: 0 }),
        () => read({ kind: 'list_order_lines', order: '7', limit: 1, offset: 10_001 }),
        () => read({ kind: 'search_supplier_orders', supplier: '4', search: 'a\nb', ...page }),
        () => read({ kind: 'get_order', pk: '7' }, 0),
        () => read({ kind: 'get_order', pk: '7' }, 5001),
      ],
      order_send_refused: [
        () => send('create_order', { ...ORDER, status: 20 }),
        () => send('create_order_line', { ...LINE, merge_items: true }),
        () => send('order_note', { ...NOTE, model_type: 'stockitem' }),
        () => transport.sendReceive(binding, '7', receive({ ...ITEM, barcode: 'X' })),
        // Another run's key.
        () =>
          transport.sendReceive(binding, '7', receive({ ...ITEM, barcode: `bi1:${LOT}:${LOT}` })),
        () => transport.sendReceive(binding, '7', receive(without(ITEM, 'barcode'))),
        () => transport.sendReceive(binding, '7/../8', receive(ITEM)),
      ],
      order_file_send_refused: [
        () => file(Buffer.from('zip'), 'application/zip'),
        () => file(Buffer.alloc(INVENTREE_UPLOAD_LIMIT_BYTES + 8193), FILE),
      ],
      stock_create_fields_refused: [
        () => transport.sendSupported(binding, 'create_stock', JSON.stringify(stock)),
      ],
    }
    for (const [reason, requests] of Object.entries(refused)) {
      for (const request of requests) {
        await expect(request(), String(request)).rejects.toThrow(reason)
      }
    }
    assert.isEmpty(calls)
  })

  test('a completion that accepts outstanding lines, and any other action, is refused unsent', async () => {
    const { calls, transport } = recording('owned-fake-effects/5')
    for (const body of ['{"accept_incomplete":true}', '{"accept_incomplete":false}', '']) {
      await expect(transport.sendOrderAction(binding, 'complete', '7', body)).rejects.toThrow(
        'order_send_refused',
      )
    }
    for (const action of ['hold', 'cancel', 'receive', '']) {
      await expect(
        transport.sendOrderAction(binding, action as 'issue', '7', '{}'),
      ).rejects.toThrow('order_send_refused')
    }
    await expect(transport.sendOrderAction(binding, 'issue', '0', '{}')).rejects.toThrow(
      'order_send_refused',
    )
    assert.isEmpty(calls)
  })

  test('no version before the fifth sends or reads back any part of an order', async () => {
    for (const capability of ['owned-fake-effects/4', 'inventree-effects/1']) {
      const { calls, transport } = recording(capability)
      const linked = { part: '1', quantity: '1', location: '3', purchase_order: '7' }
      const sends = {
        create_order: () => transport.sendSupported(binding, 'create_order', JSON.stringify(ORDER)),
        line: () => transport.sendSupported(binding, 'create_order_line', JSON.stringify(LINE)),
        note: () => transport.sendSupported(binding, 'order_note', JSON.stringify(NOTE)),
        issue: () => transport.sendOrderAction(binding, 'issue', '7', '{}'),
        receive: () => transport.sendReceive(binding, '7', receive(ITEM)),
        complete: () => transport.sendOrderAction(binding, 'complete', '7', '{}'),
        file: () => transport.sendOrderFile(binding, Buffer.from('zip'), FILE),
        readBack: () => transport.readSupported(binding, 'create_order', '7'),
        stock: () => transport.sendSupported(binding, 'create_stock', JSON.stringify(linked)),
      }
      for (const [name, send] of Object.entries(sends)) {
        await expect(send(), `${capability} ${name}`).rejects.toThrow(
          /effects_capability_refused|effects_read_refused|stock_create_fields_refused/,
        )
      }
      assert.isEmpty(calls)
    }
  })

  test('verification’s transport reads an order and sends nothing', async () => {
    const { readOnlyTransport } = await import('#/execution/verification-entry.service.ts')
    const { calls, transport } = recording('owned-fake-effects/5')
    const reader = readOnlyTransport(transport)
    await reader.readOrders(binding, { kind: 'get_order', pk: '7' })
    for (const send of [
      () => reader.sendOrderAction(binding, 'issue', '7', '{}'),
      () => reader.sendReceive(binding, '7', receive(ITEM)),
      () => reader.sendOrderFile(binding, Buffer.from('zip'), FILE),
    ]) {
      await expect(send()).rejects.toThrow('verification_is_read_only')
    }
    assert.deepEqual(calls, ['GET /api/order/po/7/'])
  })
})
