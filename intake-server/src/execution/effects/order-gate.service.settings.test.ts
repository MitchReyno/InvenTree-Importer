import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { changedBeforeStock, type OrderRun } from '#test/support/order-changes.ts'
import { orderLot } from '#test/support/order-plan.ts'

useSystemClock()

type Orders = OrderRun['inventory']['orders']
const ORDER = String(FIRST.create_order)
const PRICED = {
  lots: [orderLot(2, { line: orderLot.line({ price: '0.35', currency: 'AUD' }) })],
  details: { purchase_price: '0.35', purchase_price_currency: 'AUD' },
}

describe('order-gate.service', () => {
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
