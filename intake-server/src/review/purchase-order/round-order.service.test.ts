import type { PoolClient } from 'pg'
import type { ManualOrderPlanDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { MADE_ORDER, ORDER_DRAFT, orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import { orderRun } from '#test/support/order-run.ts'
import { roundOrder } from './round-order.service.ts'

useSystemClock()

type Run = Awaited<ReturnType<typeof orderRun>>
const MADE = String(FIRST.create_order)

async function read(run: Run) {
  const round = { runId: RUN.runId, plan: run.plan, states: await run.states() }
  return (await roundOrder(run.pool as unknown as PoolClient, round, undefined))!
}

describe('round-order.service', () => {
  test('a round without an order says nothing of one', async () => {
    const run = await orderRun()
    const { plan } = orderPlan(undefined)
    const round = { runId: RUN.runId, plan, states: [] }
    assert.isUndefined(await roundOrder(run.pool as unknown as PoolClient, round, undefined))
  })

  test('an order is unnamed until it is made, and then says what was last read', async () => {
    const run = await orderRun()
    const unsent = { draft_id: ORDER_DRAFT, pk: null, number: null, made: 'waiting' } as const
    assert.deepEqual(await read(run), { ...unsent, last_read: null })
    await run.apply()
    const { last_read: last, ...made } = await read(run)
    assert.deepInclude(made, { draft_id: ORDER_DRAFT, pk: MADE, made: 'made' })
    assert.isNotNull(made.number)
    assert.strictEqual(last!.status, 'placed')
    assert.match(last!.read_at, /^\d{4}-\d{2}-\d{2}T/)
  })

  test('the round that finishes its order reads it complete', async () => {
    const run = await orderRun({ finishes: true })
    await run.apply()
    assert.strictEqual((await read(run)).last_read!.status, 'complete')
  })

  test('an order whose create had no answer is unknown, with nothing read of it', async () => {
    let sent = false
    const run = await orderRun({}, ([method]) => {
      sent ||= method === 'sendSupported'
      return sent ? 'drop' : undefined
    })
    await run.apply()
    assert.deepInclude(await read(run), { made: 'unknown', pk: null, last_read: null })
  })

  test('an order deleted since says so, and keeps its number', async () => {
    const run = await orderRun({ finishes: true })
    run.inventory.refuse('sendOrderAction', 'drop')
    await run.apply()
    const { number } = await read(run)
    run.inventory.orders.remove('create_order', MADE)
    await run.recovered(run.keys.issue, 'verify_effect')
    const { last_read: last, ...order } = await read(run)
    assert.strictEqual(order.number, number)
    assert.strictEqual(last!.status, 'deleted')
  })

  test('a later round names the order it adds to before it reads it', async () => {
    const run = await orderRun()
    const { plan } = orderPlan(
      orderOf({ prior: MADE_ORDER, status: 'placed', lots: [orderLot(2)] }),
    )
    const named = await roundOrder(
      run.pool as unknown as PoolClient,
      { runId: RUN.runId, plan, states: [] },
      { existing: { pk: MADE_ORDER.pk, label: 'PO-0012' } } as ManualOrderPlanDto,
    )
    const { pk } = MADE_ORDER
    assert.deepEqual(named, { draft_id: ORDER_DRAFT, pk, number: 'PO-0012', last_read: null })
  })
})
