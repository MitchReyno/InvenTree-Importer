import { assert, describe, test } from 'vitest'
import { recordingsOf, type RecordedStep } from '#test/support/inventree-recordings.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { orderReader, type OrderReader } from './order-reads.ts'
import type { MatchListOperation, ReadOperation } from './transport.ts'
import type { OrderRead } from './order-requests.ts'

useSystemClock()

const { sequenceNamed, caseNamed } = recordingsOf('1.7.8')
const recorded = (name: string, step: number) => sequenceNamed(name).steps[step]!.response
const page = { limit: 100, offset: 0 }

/** The reader over one recorded reply, or one changed from it. */
function reading({ status, body }: Pick<RecordedStep['response'], 'status' | 'body'>) {
  const asked: (OrderRead | MatchListOperation | ReadOperation)[] = []
  const reply = async (operation: (typeof asked)[number]) => {
    asked.push(operation)
    const headers = { 'content-type': 'application/json' }
    return new Response(JSON.stringify(body), { status, headers })
  }
  return { reader: orderReader({ readOrders: reply, matchList: reply, read: reply }), asked }
}

type Reply = Parameters<typeof reading>[0]
const ask = <T>(reply: Reply, read: (reader: OrderReader) => Promise<T>) =>
  read(reading(reply).reader)

/** The reply with one row's or record's fields changed. */
function changed(reply: Reply, fields: Record<string, unknown>): Reply {
  const body = structuredClone(reply.body) as Record<string, unknown>
  Object.assign(Array.isArray(body.results) ? body.results[0] : body, fields)
  return { ...reply, body }
}

const malformed = { kind: 'unavailable', reason: 'malformed' } as const

describe('order-reads', () => {
  test('an order is read with its number, status, supplier and date', async () => {
    const placed = recorded('sequence_order_issue', 4)
    const read = await ask(placed, (reader) => reader.order('61'))
    assert.deepEqual(read, {
      kind: 'found',
      value: {
        pk: '61',
        reference: 'PO-0001',
        status: 'placed',
        supplier: '20',
        number: 'OR-1001',
        date: '2026-11-30',
      },
    })
    const bare = changed(placed, { supplier: null, supplier_reference: '', creation_date: null })
    const { value } = (await ask(bare, (reader) => reader.order('61'))) as { value: object }
    assert.include(value, { supplier: null, number: null, date: null })
  })

  test('only a 404 says an order was deleted', async () => {
    const order = (reply: Reply) => ask(reply, (reader) => reader.order('75'))
    assert.deepEqual(await order(recorded('sequence_order_deleted', 1)), { kind: 'not_found' })
    // A deleted order's lines answer 400, as do those of one that never was.
    const lines = await ask(recorded('sequence_order_deleted', 2), (reader) =>
      reader.lines({ kind: 'list_order_lines', order: '75', ...page }),
    )
    assert.strictEqual(lines.kind, 'unavailable')
  })

  test('an order that isn’t the one asked for, or in no known status, is refused', async () => {
    const placed = recorded('sequence_order_issue', 4)
    assert.deepEqual(await ask(placed, (reader) => reader.order('62')), malformed)
    for (const fields of [{ status: 99 }, { status: '20' }, { reference: '' }]) {
      assert.deepEqual(
        await ask(changed(placed, fields), (reader) => reader.order('61')),
        malformed,
      )
    }
  })

  test('orders are found by tag, or by supplier, whose rows must all be that supplier’s', async () => {
    const tagged = await ask(recorded('sequence_order_duplicate', 4), (reader) =>
      reader.orders({ kind: 'list_tagged_orders', tag: 'bench-order-x', ...page }),
    )
    assert.strictEqual(tagged.kind === 'found' && tagged.count, 2)

    const search = (supplier: string) =>
      ask(recorded('sequence_order_lookup', 3), (reader) =>
        reader.orders({ kind: 'search_supplier_orders', supplier, search: 'OR-1001', ...page }),
      )
    const found = await search('20')
    assert.deepEqual(found.kind === 'found' && found.rows.map(({ number }) => number), ['OR-1001'])
    assert.deepEqual(await search('21'), malformed)
  })

  test('a line is read with its key, supplier part, amounts and price', async () => {
    const listed = recorded('sequence_order_line_create', 3)
    const lines = (reply: Reply, order = '61') =>
      ask(reply, (reader) => reader.lines({ kind: 'list_order_lines', order, ...page }))
    const found = await lines(listed)
    assert.deepEqual(found.kind === 'found' && found.rows[0], {
      pk: '84',
      reference: 'bench-line-6b86b273ff34fce19d6b804eff5a3f57',
      supplierPart: '30',
      sku: 'OR-1',
      quantity: '10',
      received: '0',
      price: '0.25',
      currency: 'AUD',
    })
    assert.deepEqual(await lines(listed, '62'), malformed)
    assert.deepEqual(await lines(changed(listed, { received: '-1' })), malformed)
    // With no price InvenTree names its default currency all the same.
    const unpriced = await lines(changed(listed, { purchase_price: null, part: null, sku: null }))
    const row = unpriced.kind === 'found' ? unpriced.rows[0] : undefined
    assert.deepInclude(row, { price: null, currency: null, supplierPart: null, sku: null })
  })

  test('a setting is a switch or a currency, and no other setting’s', async () => {
    const setting = (step: number, name: Parameters<OrderReader['setting']>[0]) =>
      ask(recorded('sequence_order_settings', step), (reader) => reader.setting(name))
    assert.deepEqual(await setting(0, 'PURCHASEORDER_AUTO_COMPLETE'), {
      kind: 'found',
      value: { setting: 'PURCHASEORDER_AUTO_COMPLETE', value: false },
    })
    const currency = await setting(6, 'INVENTREE_DEFAULT_CURRENCY')
    assert.match(String(currency.kind === 'found' && currency.value.value), /^[A-Z]{3}$/)
    assert.deepEqual(await setting(0, 'PURCHASEORDER_CONVERT_CURRENCY'), malformed)
  })

  test('a supplier part is read with its pack, and must be the Part’s and supplier’s', async () => {
    const reply = caseNamed('supplier_part_list_for_part_paged').response
    const parts = (from: Reply, supplier = '1') =>
      ask(from, (reader) =>
        reader.supplierParts({ kind: 'list_supplier_parts', part: '1', supplier, ...page }),
      )
    const found = await parts(changed(reply, { pack_quantity_native: 50, packaging: 'Reel' }))
    assert.deepEqual(found.kind === 'found' && found.rows, [
      { pk: '1', sku: 'bi085-recording-SKU-1', pack: '50', packaging: 'Reel' },
    ])
    assert.deepEqual(await parts(reply, '2'), malformed)
    assert.deepEqual(await parts(changed(reply, { pack_quantity_native: 0 })), malformed)
  })

  test('a Part says whether it is bought and whether it is virtual', async () => {
    const reply = caseNamed('part_read').response
    const pk = String((reply.body as { pk: number }).pk)
    const read = await ask(reply, (reader) => reader.part(pk))
    assert.deepEqual(read, {
      kind: 'found',
      value: { pk, purchaseable: true, virtual: false },
    })
  })
})
