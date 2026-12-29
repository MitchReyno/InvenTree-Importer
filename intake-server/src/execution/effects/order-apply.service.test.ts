import { assert, describe, test } from 'vitest'
import { orderTag } from '#/inventory/order-requests.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { SOURCE } from '#test/support/effects-run-plan.ts'
import { FIRST, onCreate } from '#test/support/fake-inventory.ts'
import { ORDER_DRAFT, ORDER_SUPPLIER } from '#test/support/order-plan.ts'
import { orderRun } from '#test/support/order-run.ts'

useSystemClock()

const TAG = orderTag(SOURCE, ORDER_DRAFT)
const OURS = {
  supplier: ORDER_SUPPLIER,
  supplier_reference: 'SO-1',
  creation_date: '2026-12-01',
  tags: [TAG],
}

describe('order-apply.service', () => {
  test('an order is made, noted, issued, received and completed, each once', async () => {
    const create = { description: 'Bench Intake: Bags', currency: 'AUD', note: 'Two bags' }
    const run = await orderRun({ create, finishes: true })
    assert.strictEqual((await run.apply()).state, 'settled_complete')
    assert.deepEqual(run.writes(), [
      'create_order',
      'order_note',
      'create_order_line',
      'sendOrderAction',
      'sendReceive',
      'sendOrderAction',
    ])
    assert.strictEqual((await run.apply()).state, 'settled_complete')
    assert.lengthOf(run.writes(), 6)
  })

  describe('an order or line', () => {
    test('whose reply was lost is found by its key and used', async () => {
      for (const kind of ['create_order', 'create_order_line']) {
        const run = await orderRun({}, onCreate(kind, 'drop'))
        assert.strictEqual((await run.apply()).state, 'settled_complete', kind)
        assert.lengthOf(
          run.writes().filter((write) => write === kind),
          1,
        )
      }
    })

    test('InvenTree has already is used without a create', async () => {
      const run = await orderRun()
      const { pk } = run.inventory.orders.addOrder(OURS)
      assert.strictEqual((await run.apply()).state, 'settled_complete')
      assert.notInclude(run.writes(), 'create_order')
      assert.deepEqual((await run.state(run.keys.order)).remotePks, [pk])
    })

    test('that never arrived is looked for on each check, and never sent again', async () => {
      for (const step of ['order', 'line'] as const) {
        const run = await orderRun()
        const kind = step === 'order' ? 'create_order' : 'create_order_line'
        run.inventory.refuse(kind, 'drop')
        assert.strictEqual((await run.apply()).state, 'recovery_required')
        await run.recovered(run.keys[step], 'verify_effect')
        assert.deepEqual(await run.ends(run.keys[step]), ['unknown'])
        assert.lengthOf(
          run.writes().filter((write) => write === kind),
          1,
        )
      }
    })

    test('found twice, or for something else, stops', async () => {
      for (const [orders, reason] of [
        [[OURS, OURS], 'order_not_unique'],
        [[{ ...OURS, supplier: '71' }], 'order_differs'],
        [[{ ...OURS, supplier_reference: 'SO-2' }], 'order_differs'],
      ] as const) {
        const run = await orderRun()
        orders.forEach((order) => run.inventory.orders.addOrder(order))
        await run.apply()
        assert.deepEqual(await run.ends(run.keys.order), [reason])
        assert.deepEqual(run.writes(), [])
      }
    })

    test('InvenTree refused ends, with the lot on it ruled out', async () => {
      const run = await orderRun()
      const body = { part: ['Invalid pk "5001" - object does not exist.'] }
      run.inventory.refuse('create_order_line', { status: 400, body })
      await run.apply()
      const { line, stock } = run.keys
      assert.deepEqual(await run.ends(line, stock), ['refused', 'none'])
      assert.strictEqual((await run.state(stock)).ruledOutBy, 'not_made')
      assert.notInclude(run.writes(), 'sendReceive')
    })
  })

  describe('issuing or completing', () => {
    test('a lost reply is settled by the order’s status', async () => {
      const run = await orderRun({}, ([method]) =>
        method === 'sendOrderAction' ? 'drop' : undefined,
      )
      assert.strictEqual((await run.apply()).state, 'settled_complete')
      assert.lengthOf(
        run.writes().filter((write) => write === 'sendOrderAction'),
        1,
      )
    })

    test('one that did nothing twice is left as it is', async () => {
      const run = await orderRun()
      const { issue, stock } = run.keys
      run.inventory.refuse('sendOrderAction', 'drop')
      assert.strictEqual((await run.apply()).state, 'recovery_required')
      run.inventory.refuse('sendOrderAction', 'drop')
      await run.recovered(issue, 'resend_order_action')
      await run.recovered(issue, 'leave_order_as_is')
      assert.deepEqual(await run.ends(issue, stock), ['order_left_as_is', 'none'])
      assert.lengthOf(
        run.writes().filter((write) => write === 'sendOrderAction'),
        2,
      )
    })

    test('an order someone moved on is written to no more', async () => {
      const run = await orderRun({}, ([method, kind]) => {
        if (method === 'sendSupported' && kind === 'create_order') {
          run.inventory.orders.move(String(FIRST.create_order), 'Cancelled')
        }
        return undefined
      })
      await run.apply()
      assert.deepEqual(run.writes(), ['create_order'])
      assert.deepEqual(await run.ends(run.keys.line), ['order_status_changed'])
    })
  })
})
