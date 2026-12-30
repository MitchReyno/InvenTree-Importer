import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { changedBeforeStock, type OrderRun } from '#test/support/order-changes.ts'

useSystemClock()

type Orders = OrderRun['inventory']['orders']
const [ORDER, LINE] = [FIRST.create_order, FIRST.create_order_line].map(String) as [string, string]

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
})
