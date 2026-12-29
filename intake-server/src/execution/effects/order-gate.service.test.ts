import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'

import { FIRST } from '#test/support/fake-inventory.ts'
import { orderLot } from '#test/support/order-plan.ts'
import { orderRun } from '#test/support/order-run.ts'

useSystemClock()

type Orders = Awaited<ReturnType<typeof orderRun>>['inventory']['orders']
const [ORDER, LINE] = [FIRST.create_order, FIRST.create_order_line].map(String) as [string, string]
const PRICED = {
  lots: [orderLot(2, { line: orderLot.line({ price: '0.35', currency: 'AUD' }) })],
  details: { purchase_price: '0.35', purchase_price_currency: 'AUD' },
}

/** Changes InvenTree once the order is placed, just before its stock is written, and applies. */
async function changedBeforeStock(
  change: (orders: Orders) => unknown,
  order: Parameters<typeof orderRun>[0] = {},
) {
  let changed = false
  const run = await orderRun(order, ([method]) => {
    if (method === 'scanOwnKey' && !changed) {
      changed = true
      change(run.inventory.orders)
    }
    return undefined
  })
  await run.apply()
  const writes = run.writes()
  const stockWritten = writes.includes('sendReceive') || writes.includes('create_stock')
  return { end: (await run.ends(run.keys.stock))[0], stockWritten, run }
}

describe('order-gate.service', () => {
  test('nothing is received once the order or its line is not as approved', async () => {
    for (const [change, reason] of [
      [(o: Orders) => o.move(ORDER, 'On Hold'), 'order_status_changed'],
      [(o: Orders) => o.move(ORDER, 'Cancelled'), 'order_status_changed'],
      [(o: Orders) => o.move(ORDER, 'Pending'), 'order_status_changed'],
      [(o: Orders) => o.move(ORDER, 'Complete'), 'order_status_changed'],
      [(o: Orders) => o.change('create_order', ORDER, { supplier: 71 }), 'order_differs'],
      [(o: Orders) => o.change('create_order_line', LINE, { quantity: 3 }), 'order_line_differs'],
      [(o: Orders) => o.change('create_order_line', LINE, { received: 1 }), 'order_line_received'],
    ] as const) {
      const { end, stockWritten } = await changedBeforeStock(change)
      assert.deepEqual([end, stockWritten], [reason, false], String(change))
    }
  })

  test('a deleted order or line rules its stock out', async () => {
    for (const family of ['create_order', 'create_order_line'] as const) {
      const pk = family === 'create_order' ? ORDER : LINE
      const { stockWritten, run } = await changedBeforeStock((o) => o.remove(family, pk))
      assert.isFalse(stockWritten)
      assert.isTrue((await run.state(run.keys.stock)).targetDeleted, family)
    }
  })

  test('automatic completion stops a receive only when the round leaves its order open', async () => {
    const on = (o: Orders) => o.set('PURCHASEORDER_AUTO_COMPLETE', true)
    assert.strictEqual((await changedBeforeStock(on)).end, 'order_settings_changed')
    for (const order of [{ finishes: true }, { autoComplete: true }]) {
      assert.strictEqual((await changedBeforeStock(on, order)).end, 'confirmed')
    }
  })

  test('a price is received only while InvenTree would keep it as it is', async () => {
    const converting = (currency: string) => (o: Orders) => {
      o.set('PURCHASEORDER_CONVERT_CURRENCY', true)
      o.set('INVENTREE_DEFAULT_CURRENCY', currency)
    }
    const converted = await changedBeforeStock(converting('USD'), PRICED)
    assert.deepEqual([converted.end, converted.stockWritten], ['order_settings_changed', false])
    assert.isTrue((await changedBeforeStock(converting('AUD'), PRICED)).stockWritten)
    // A line without a price has none to convert.
    assert.isTrue((await changedBeforeStock(converting('USD'))).stockWritten)
  })

  test('stock that only names its order takes a complete one, but not a cancelled one', async () => {
    const named = { lots: [orderLot(2, { supplierPart: null, line: null })] }
    const ends = async (status: 'Complete' | 'Cancelled') =>
      (await changedBeforeStock((o) => o.move(ORDER, status), named)).end
    assert.strictEqual(await ends('Complete'), 'confirmed')
    assert.strictEqual(await ends('Cancelled'), 'order_status_changed')
  })
})
