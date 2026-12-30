import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { orderPlan } from '#test/support/order-plan.ts'
import { orderRun } from '#test/support/order-run.ts'
import { orderFactsFor } from './order-facts.service.ts'

useSystemClock()

type Run = Awaited<ReturnType<typeof orderRun>>
const LINE = String(FIRST.create_order_line)
const factsOf = async (run: Run, key: string) =>
  (await orderFactsFor(run.pool, RUN.runId, run.plan)).get(key)!

describe('order-facts.service', () => {
  test('nothing is known of a step before it is sent, or of a run with no order', async () => {
    const run = await orderRun()
    const { line, issue, stock } = run.keys
    for (const key of [line, issue, stock]) {
      const unsent = { sentAt: null, resent: false, refused: false, unchangedBy: null }
      assert.deepEqual(await factsOf(run, key), unsent)
    }
    assert.isUndefined(await factsOf(run, run.keys.order))
    const { plan } = orderPlan(undefined)
    assert.strictEqual((await orderFactsFor(run.pool, RUN.runId, plan)).size, 0)
  })

  test('a receive did nothing only when no item has its key and its line is untouched', async () => {
    const run = await orderRun()
    const { stock } = run.keys
    run.inventory.refuse('sendReceive', 'drop')
    await run.apply()
    const first = await factsOf(run, stock)
    assert.isNotNull(first.sentAt)
    assert.isNotNull(first.unchangedBy)
    assert.isFalse(first.resent)

    run.inventory.refuse('sendReceive', 'drop')
    await run.recovered(stock, 'resend_receive')
    const second = await factsOf(run, stock)
    assert.isTrue(second.resent)
    assert.isNotNull(second.unchangedBy)
    assert.notStrictEqual(second.unchangedBy, first.unchangedBy)

    run.inventory.orders.change('create_order_line', LINE, { received: 1 })
    await run.recovered(stock, 'verify_effect')
    assert.isNull((await factsOf(run, stock)).unchangedBy)
  })

  test('an issue did nothing when its order was still waiting after the send', async () => {
    const run = await orderRun()
    const { issue } = run.keys
    run.inventory.refuse('sendOrderAction', 'drop')
    await run.apply()
    assert.isNotNull((await factsOf(run, issue)).unchangedBy)
    await run.recovered(issue, 'resend_order_action')
    assert.deepInclude(await factsOf(run, issue), { resent: true, unchangedBy: null })
  })

  test('a line counts as refused only while every send was', async () => {
    for (const [reply, refused] of [
      [{ status: 400, body: { quantity: ['A valid number is required.'] } }, true],
      ['drop', false],
    ] as const) {
      const run = await orderRun()
      run.inventory.refuse('create_order_line', reply)
      await run.apply()
      assert.strictEqual((await factsOf(run, run.keys.line)).refused, refused)
    }
  })
})
