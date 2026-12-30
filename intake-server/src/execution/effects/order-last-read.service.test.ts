import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { orderRun } from '#test/support/order-run.ts'
import { orderLastRead } from './order-last-read.service.ts'

useSystemClock()

const MADE = String(FIRST.create_order)

describe('order-last-read.service', () => {
  test('the latest answered read of the order wins, and a deleted one keeps its number', async () => {
    const run = await orderRun({ finishes: true })
    const read = (pk = MADE) => orderLastRead(run.pool as unknown as PoolClient, RUN.runId, pk)
    assert.deepEqual(await read(), { read: null, number: null })
    run.inventory.refuse('sendOrderAction', 'drop')
    await run.apply()
    const made = await read()
    assert.strictEqual(made.read!.status, 'pending')
    assert.isNotNull(made.number)
    run.inventory.orders.remove('create_order', MADE)
    await run.recovered(run.keys.issue, 'verify_effect')
    const gone = await read()
    assert.deepEqual([gone.read!.status, gone.number], ['deleted', made.number])
    // Nothing of another order is taken for this one's.
    assert.deepEqual(await read('99999'), { read: null, number: null })
  })

  test('a 404 that isn’t InvenTree’s own says nothing of the order', async () => {
    const page = { status: 404, body: { detail: 'Not found.' } }
    let lost = false
    const run = await orderRun({ finishes: true }, ([method, asked]) =>
      lost && method === 'readOrders' && (asked as { kind: string }).kind === 'get_order'
        ? page
        : undefined,
    )
    run.inventory.refuse('sendOrderAction', 'drop')
    await run.apply()
    lost = true
    await run.recovered(run.keys.issue, 'verify_effect')
    const { read } = await orderLastRead(run.pool as unknown as PoolClient, RUN.runId, MADE)
    assert.strictEqual(read!.status, 'pending')
  })
})
