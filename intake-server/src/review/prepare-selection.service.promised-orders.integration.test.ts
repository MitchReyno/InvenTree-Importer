import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import { ORDER_PROMISES, type OrderPromise } from '@invimport/contracts'
import { observe } from '#test/support/batch-routes.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { supplierSettings } from '#test/support/new-supplier.ts'
import { orderSetting } from '#test/support/order-settings.ts'
import { orderedBatch } from '#test/support/ordered-batch.ts'
import { importRounds } from '#test/support/rounds.ts'

useSystemClock()

interface StoredOrder {
  pk: number
  status_text: string
  supplier_reference: string
  lines: { quantity: number; received: number }[]
}

/** A batch with an order, whose rounds are applied, with automatic completion off as the guide asks. */
async function orderRounds(t: TestContext) {
  const batch = await orderedBatch(t)
  const { fixture, fake } = batch
  await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  const rounds = importRounds(fixture, batch)
  const orders = async () => (await fake.orders()) as unknown as StoredOrder[]
  /**
   * A round before whose sends someone adds these orders with the batch's tag to InvenTree. Gives
   * each order's ID.
   */
  const stopped = async (added: Record<string, unknown>[]) => {
    const preview = await batch.prepared()
    const { effects } = await batch.plan(preview)
    const asked = effects!.find(({ kind }) => kind === 'create_order')!.input
    const runId = await rounds.approved(preview)
    const pks: string[] = []
    for (const fields of added) {
      const { supplier, supplier_reference, creation_date, tag } = asked
      const body = { supplier, supplier_reference, creation_date, tags: [tag], ...fields }
      const made = await fake.addToOrders('order', body)
      pks.push(String(made))
    }
    await rounds.apply(runId)
    const order = (await rounds.states(runId)).find(({ kind }) => kind === 'create_order')!
    assert.isEmpty(await fake.items())
    return { conflict: order.conflict, pks }
  }
  /** The lot's next round is received on `pk`, the only order there. */
  const usesOrder = async (pk: string) => {
    const { result } = await rounds.round()
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const [order, ...more] = await orders()
    assert.isEmpty(more)
    assert.strictEqual(String(order!.pk), pk)
    assert.deepEqual(
      order!.lines.map(({ received }) => received > 0),
      [true],
    )
    assert.lengthOf(await fake.items(), 1)
  }
  return { ...batch, ...rounds, orders, stopped, usesOrder }
}

const CASES: Record<OrderPromise, (t: TestContext) => Promise<void>> = {
  async order_one_left(t) {
    const { stopped, usesOrder, codes, fake } = await orderRounds(t)
    const { conflict, pks } = await stopped([{}, {}])
    assert.strictEqual(conflict, 'order_not_unique')
    assert.isNotEmpty(await codes())
    await fake.deleteOrder(pks[1]!)
    await usesOrder(pks[0]!)
  },

  async order_put_right(t) {
    const { stopped, usesOrder, codes, fixture } = await orderRounds(t)
    const { conflict, pks } = await stopped([{ supplier_reference: 'SO-78' }])
    assert.strictEqual(conflict, 'order_differs')
    assert.isNotEmpty(await codes())
    await fixture.db.pool.query(
      `UPDATE fake_order SET supplier_reference = 'SO-77' WHERE pk = $1`,
      [pks[0]],
    )
    await usesOrder(pks[0]!)
  },
}

describe('what the pages promise of a round’s order', () => {
  for (const [key, promise] of Object.entries(ORDER_PROMISES)) {
    test(promise, CASES[key as OrderPromise])
  }
})

describe('the rounds of one order', () => {
  test('a second round adds its lot to the order the first made, then completes it', async (t) => {
    const batch = await orderRounds(t)
    const { a, b, round, plan, finishing, approved, apply, orders, fake } = batch
    const first = await round([a])
    assert.strictEqual(first.result.state, 'settled_complete')
    const made = first.states.find(({ kind }) => kind === 'create_order')!

    await batch.prepared([b])
    const preview = await finishing(true, [b])
    const { purchaseOrder, effects } = await plan(preview)
    assert.deepEqual(purchaseOrder!.prior, {
      runId: first.runId,
      intentId: made.createIntentId,
      pk: made.remotePks[0],
    })
    assert.notInclude(
      effects!.map(({ kind }) => kind),
      'create_order',
    )
    const result = await apply(await approved(preview))
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))

    const [order, ...more] = await orders()
    assert.isEmpty(more)
    assert.strictEqual(order!.status_text, 'Complete')
    assert.lengthOf(order!.lines, 2)
    assert.isTrue(order!.lines.every(({ quantity, received }) => quantity === received))
    assert.lengthOf(await fake.items(), 2)
  })
})

/** Two lots on new Parts with no supplier number, which get made-up ones to be ordered by. */
async function placeholderRound(t: TestContext) {
  const batch = await catalogueBatch(t)
  const { capture, edit, fixture } = batch
  await fixture.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  const settings = {
    ...supplierSettings([{ draft_id: randomUUID(), name: 'Rockby' }]),
    default_location: {
      mode: 'set' as const,
      value: await observe(fixture, capture.batch.id, 'location', '43'),
    },
  }
  const purchase_order = orderSetting({ missing_sku: 'placeholder' })
  await edit({ ...settings, intent: { ...settings.intent, purchase_order } })
  const rounds = importRounds(fixture, batch)
  return {
    ...rounds,
    fake: fixture.fake,
    preview: await batch.prepared([capture.a.id, capture.b.id]),
  }
}

describe('new Parts on an order', () => {
  test('each is received as its made-up supplier part', async (t) => {
    const { approved, apply, fake, preview } = await placeholderRound(t)
    const result = await apply(await approved(preview))
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const items = await fake.items()
    assert.lengthOf(items, 2)
    const [order] = (await fake.orders()) as unknown as StoredOrder[]
    assert.lengthOf(order!.lines, 2)
  })

  test('one InvenTree made virtual isn’t received', async (t) => {
    const { approved, apply, states, fake, preview } = await placeholderRound(t)
    const runId = await approved(preview)
    let part: string | undefined
    await apply(runId, {
      checkpoint: async (phase) => {
        if (part || phase !== 'result_committed') {
          return
        }
        const made = (await states(runId)).find(({ kind }) => kind === 'create_part')!
        part = made.remotePks[0]
        if (part) {
          await fake.makeVirtual(part)
        }
      },
    })
    const conflicts = (await states(runId)).flatMap(({ conflict }) => conflict ?? [])
    assert.deepEqual(conflicts, ['part_virtual'])
    assert.lengthOf(await fake.items(), 1)
  })
})
