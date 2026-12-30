import { assert, describe, test } from 'vitest'
import { contributionBarcode } from '#/execution/plan.ts'
import { orderLineKey, orderTag } from '#/inventory/order-requests.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { id, SOURCE } from '#test/support/effects-run-plan.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { HELD_SUPPLIER_PART, ORDER_DRAFT, ORDER_SUPPLIER } from '#test/support/order-plan.ts'
import { orderRun } from '#test/support/order-run.ts'

useSystemClock()

const TAG = orderTag(SOURCE, ORDER_DRAFT)
const OURS = {
  supplier: ORDER_SUPPLIER,
  supplier_reference: 'SO-1',
  creation_date: '2026-12-01',
  tags: [TAG],
}
/** The line the run's lot would have. */
const EQUAL_LINE = {
  part: HELD_SUPPLIER_PART,
  quantity: '2.5',
  reference: orderLineKey(contributionBarcode(SOURCE, id(202))),
}

describe('order-apply.service', () => {
  test('an order or line is still as made when a check reads it, sent or found', async () => {
    for (const found of [false, true]) {
      const run = await orderRun()
      const { order, line } = run.keys
      if (found) {
        const { pk } = run.inventory.orders.addOrder(OURS)
        run.inventory.orders.addLine({ ...EQUAL_LINE, order: pk })
      }
      await run.apply()
      for (const key of [order, line]) {
        assert.strictEqual((await run.state(key)).foundDone, found)
        await run.recovered(key, 'verify_effect')
        assert.strictEqual((await run.state(key)).verification, 'matches')
      }
    }
  })

  test('an order someone renamed is still ours, and one moved to another supplier isn’t', async () => {
    const run = await orderRun()
    const { order } = run.keys
    const pk = String(FIRST.create_order)
    await run.apply()
    run.inventory.orders.change('create_order', pk, { supplier_reference: 'SO-2' })
    await run.recovered(order, 'verify_effect')
    assert.strictEqual((await run.state(order)).verification, 'matches')
    run.inventory.orders.change('create_order', pk, { supplier: 999 })
    await run.recovered(order, 'verify_effect')
    assert.strictEqual((await run.state(order)).verification, 'missing_or_changed')
  })
})
