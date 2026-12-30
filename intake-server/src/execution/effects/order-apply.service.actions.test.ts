import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { orderRun } from '#test/support/order-run.ts'

useSystemClock()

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
