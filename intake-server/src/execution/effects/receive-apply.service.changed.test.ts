import { assert, describe, test } from 'vitest'
import { claimsReader, saidNotMade } from '#/execution/claims.service.ts'
import { manualClock, useSystemClock, withClock } from '#test/support/clocks.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { lostReceive, receives, unsentReceive, type OrderRun } from '#test/support/order-changes.ts'
import { orderRun } from '#test/support/order-run.ts'
import { neverMade } from './state-rules.ts'

useSystemClock()

const [ORDER, LINE, ITEM] = [FIRST.create_order, FIRST.create_order_line, FIRST.create_stock].map(
  String,
) as [string, string, string]
/** A minute after the journal in memory dates every send. */
const JUST_SENT = manualClock(0, Date.parse('2026-01-01T00:01:00Z')).clock

describe('receive-apply.service', () => {
  test('one that can’t be sent again as approved ends, and its lot may be planned again', async () => {
    const changes: [string, (made: OrderRun['inventory']['orders']) => unknown][] = [
      ['order_line_differs', (made) => made.change('create_order_line', LINE, { quantity: 40 })],
      ['order_status_changed', (made) => made.move(ORDER, 'On Hold')],
      ['order_differs', (made) => made.change('create_order', ORDER, { supplier: 999 })],
      ['order_settings_changed', (made) => made.set('PURCHASEORDER_AUTO_COMPLETE', true)],
    ]
    for (const [reason, change] of changes) {
      const run = await unsentReceive()
      const { stock } = run.keys
      change(run.inventory.orders)

      await withClock(JUST_SENT, () => run.recovered(stock, 'resend_receive'))
      assert.deepEqual(await run.ends(stock), ['unknown'], `${reason}: the first may still land`)
      await run.recovered(stock, 'resend_receive')
      assert.deepEqual(await run.ends(stock), [reason])
      assert.lengthOf(receives(run), 1, reason)
      assert.isTrue(neverMade(await run.state(stock)), reason)
      const { targetId, operations } = run.plan
      const lot = operations[0]!.contributionKey
      const chain = (await claimsReader(run.client).lots(targetId, [lot])).get(lot)!
      assert.lengthOf(saidNotMade(chain), 1, 'so the lot isn’t split')
    }
  })

  test('a line found changed by its own check can still end the receive on it', async () => {
    const run = await unsentReceive()
    const { stock, line } = run.keys
    run.inventory.orders.change('create_order_line', LINE, { quantity: 40 })
    await run.recovered(line, 'verify_effect')
    assert.strictEqual((await run.state(line)).verification, 'missing_or_changed')

    await run.recovered(stock, 'resend_receive')
    assert.deepEqual(await run.ends(stock), ['order_line_differs'])
  })

  test('one that landed is this lot’s though its order has gone since', async () => {
    const run = await orderRun({}, (call) => {
      if (call[0] === 'sendReceive') {
        // InvenTree keeps the item and clears its order (`on_delete=SET_NULL`, stock/models.py).
        run.inventory.records.get(`create_stock:${ITEM}`)!.purchase_order = null
        run.inventory.orders.remove('create_order_line', LINE)
        run.inventory.orders.remove('create_order', ORDER)
      }
      return lostReceive(call)
    })
    await run.apply()
    assert.deepEqual(await run.ends(run.keys.stock), ['confirmed'])
  })

  test('an item on no order isn’t this lot’s while the order is there', async () => {
    const run = await orderRun({}, (call) => {
      if (call[0] === 'sendReceive') {
        run.inventory.records.get(`create_stock:${ITEM}`)!.purchase_order = null
      }
      return lostReceive(call)
    })
    await run.apply()
    assert.deepEqual(await run.ends(run.keys.stock), ['attribution_key_taken'])
  })
})
