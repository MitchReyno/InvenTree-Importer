import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { ORDER_PROMISES, type ManualRunDto, type OrderPromise } from '@invimport/contracts'
import { observe } from '#test/support/batch-routes.ts'
import { catalogueBatch, COMPONENTS } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { loseSends } from '#test/support/losing-rounds.ts'
import { supplierSettings } from '#test/support/new-supplier.ts'
import { crash, Crash, once } from '#test/support/order-effects.ts'
import { orderedSettings, orderSetting } from '#test/support/order-settings.ts'
import { orderedBatch } from '#test/support/ordered-batch.ts'
import { importRounds } from '#test/support/rounds.ts'

useSystemClock()

interface StoredOrder {
  pk: number
  supplier: number
  tags: string[]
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
  /** A round whose order was made, with its reply lost, and changed by someone before the look. */
  const lost = async (change: (pk: string) => Promise<unknown>) => {
    const runId = await rounds.approved(await batch.prepared())
    let made: string | undefined
    await fake.fault('order_create_lost')
    await rounds.apply(runId, {
      checkpoint: async (phase, kind) => {
        const [order] = await orders()
        if (!made && order && phase === 'result_committed' && kind === 'create') {
          made = String(order.pk)
          await change(made)
        }
      },
    })
    await fake.fault('none')
    const order = (await rounds.states(runId)).find(({ kind }) => kind === 'create_order')!
    assert.isNotNull(order.createIntentId)
    return { conflict: order.conflict, pk: made! }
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
  /** The order turned off, then on, as the page does it, whose next round of `lot` makes another. */
  const startsAnother = async (lot: string) => {
    const before = (await orders()).length
    await batch.accepted(batch.ordered({ enabled: false }))
    await batch.accepted(batch.ordered({ draft_id: randomUUID() }))
    const { result } = await rounds.round([lot])
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const all = await orders()
    assert.lengthOf(all, before + 1)
    assert.lengthOf(all.at(-1)!.lines, 1)
  }
  return { ...batch, ...rounds, lost, orders, startsAnother, stopped, usesOrder }
}

const CASES: Record<OrderPromise, (t: TestContext) => Promise<void>> = {
  async order_one_left(t) {
    const { stopped, usesOrder, codes, fake } = await orderRounds(t)
    const { conflict, pks } = await stopped([{}, {}])
    assert.strictEqual(conflict, 'order_not_unique')
    assert.isNotEmpty(await codes())
    await fake.deleteOrder(pks[1]!)
    await usesOrder(pks[0]!)

    const sent = await orderRounds(t)
    let copy: string
    const { conflict: ended, pk } = await sent.lost(async () => {
      const [{ supplier, tags }] = (await sent.orders()) as [StoredOrder]
      copy = await sent.fake.addToOrders('order', { supplier: String(supplier), tags })
    })
    assert.strictEqual(ended, 'order_not_unique')
    assert.include(await sent.codes(), 'order_not_unique')
    await sent.fake.deleteOrder(copy!)
    await sent.usesOrder(pk)
  },

  async order_started(t) {
    const deleted = await orderRounds(t)
    await deleted.round([deleted.a])
    const [made] = await deleted.orders()
    await deleted.fake.deleteOrder(String(made!.pk))
    assert.include(await deleted.codes([deleted.b]), 'order_ended')
    await deleted.startsAnother(deleted.b)

    const kept = await orderRounds(t)
    const runId = await kept.approved(await kept.prepared())
    await expect(
      kept.apply(runId, { checkpoint: once('intent_committed', 'create', crash) }),
    ).rejects.toThrow(Crash)
    const order = (await kept.states(runId)).find(({ kind }) => kind === 'create_order')!
    const { supplier } = { supplier: String(PART_144.supplier.pk) }
    const remotePk = await kept.fake.addToOrders('order', { supplier, tags: [] })
    await answerEffect(kept, runId, order.operationKey, { kind: 'name_record', remotePk })
    await answerEffect(kept, runId, order.operationKey, { kind: 'keep_as_found', remotePk })
    assert.include(await kept.codes(), 'order_differs')
    await kept.startsAnother(kept.a)
  },

  async order_put_right(t) {
    const { stopped, usesOrder, codes, fake } = await orderRounds(t)
    const { conflict, pks } = await stopped([{ supplier_reference: 'SO-78' }])
    assert.strictEqual(conflict, 'order_differs')
    assert.isNotEmpty(await codes())
    await fake.renameOrder(pks[0]!, 'SO-77')
    await usesOrder(pks[0]!)

    const sent = await orderRounds(t)
    const { conflict: ended, pk } = await sent.lost((made) => sent.fake.renameOrder(made, 'SO-78'))
    assert.strictEqual(ended, 'order_differs')
    assert.include(await sent.codes(), 'order_differs')
    await sent.fake.renameOrder(pk, 'SO-77')
    await sent.usesOrder(pk)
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
  const lots = [capture.a.id, capture.b.id]
  return {
    ...rounds,
    fixture,
    lots,
    fake: fixture.fake,
    preview: await batch.prepared(lots),
  }
}

/** Lot A is received on the order, and lot B has no part number, so it is only linked to it. */
async function linkedRound(t: TestContext) {
  const batch = await catalogueBatch(t)
  const { capture, edit, fixture } = batch
  await fixture.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  const supplier = { ...PART_144.supplier, is_manufacturer: false, is_supplier: true }
  await fixture.fake.seedCatalogue({ companies: [supplier] })
  const company = await observe(fixture, capture.batch.id, 'company', String(supplier.pk))
  /** Gives a lot's new Part a number from the supplier, so the lot gets a line. */
  const numbered = async (lotId: string, sku: string) => {
    const { part_subject_id: id } = capture.batch.lots.find((lot) => lot.id === lotId)!
    const { choice } = capture.batch.parts.find((part) => part.id === id)!
    assert(choice?.mode === 'create')
    const spec = { ...choice.spec, supplier: { company, sku } }
    await edit({ kind: 'part', id: id!, choice: { mode: 'create', spec } })
  }
  await numbered(capture.a.id, 'M-256')
  const drawer = await observe(fixture, capture.batch.id, 'location', '43')
  const purchaseOrder = orderSetting()
  const noted = (order: string | null) =>
    edit({
      ...orderedSettings(company, purchaseOrder),
      default_location: { mode: 'set' as const, value: drawer },
      notes: { batch: null, order },
    })
  await noted('Two bags')
  const step = async (runId: string, kind: string) => {
    const { value } = await fixture.http(`/runs/${runId}`)
    return (value as ManualRunDto).supported_effects!.find((item) => item.kind === kind)!
  }
  return { ...batch, ...importRounds(fixture, batch), noted, numbered, step }
}

describe('a lot only linked to its order', () => {
  test('can’t complete it, and is told which order to complete by hand', async (t) => {
    const batch = await linkedRound(t)
    const { capture, fixture, noted, step } = batch
    const [a, b] = [capture.a.id, capture.b.id]
    const runId = await batch.approved(await batch.prepared([a, b]))
    await loseSends(fixture.db.pool, batch, runId, (kind) => kind === 'create_order')
    for (const kind of ['issue_order', 'complete_order']) {
      assert.deepInclude(await step(runId, kind), { may_prepare_again: true, wanted_by: [a] })
    }

    await noted(null)
    const { states } = await batch.round([a])
    assert.notInclude(
      states.map(({ kind }) => kind),
      'complete_order',
    )
    const made = states.find(({ kind }) => kind === 'create_order')!
    const goes_on = { model: 'purchaseorder', pk: made.remotePks[0]! } as const
    assert.strictEqual((await step(runId, 'issue_order')).prepared_again?.round_number, '2')
    for (const kind of ['order_note', 'complete_order']) {
      const left = await step(runId, kind)
      assert.deepInclude(left, { goes_on }, kind)
      assert.isTrue(left.wanted_by?.includes(b), kind)
      assert.notProperty(left, 'may_prepare_again')
      assert.notProperty(left, 'needs_nobody')
    }
  })

  test('still wants it issued when a later round of another lot takes that up', async (t) => {
    const batch = await linkedRound(t)
    const { capture, fixture, numbered, step } = batch
    const lots = [capture.a.id, capture.b.id]
    const runId = await batch.approved(await batch.prepared(lots))
    await loseSends(fixture.db.pool, batch, runId, (kind) => kind === 'create_order')
    const third = await batch.addLotIn(String(COMPONENTS))
    await numbered(third, 'M-6116')
    await batch.round([third])

    const issue = await step(runId, 'issue_order')
    assert.strictEqual(issue.prepared_again?.round_number, '2')
    assert.sameMembers(issue.wanted_by!, lots)
  })
})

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

  test('one never made is asked for by its own lot until a later round has it', async (t) => {
    const batch = await placeholderRound(t)
    const { fixture, lots, preview } = batch
    const runId = await batch.approved(preview)
    await loseSends(fixture.db.pool, batch, runId, (kind) => kind === 'supplier')
    const made = async () => {
      const { value } = await fixture.http(`/runs/${runId}`)
      return (value as ManualRunDto).supported_effects!.filter(({ kind }) => kind === 'supplier')
    }
    const first = await made()
    assert.sameDeepMembers(
      first.map((step) => step.wanted_by),
      lots.map((lot) => [lot]),
    )
    assert.isTrue(first.every((step) => !step.prepared_again))

    // InvenTree has the Part by now, so the next round makes the number as one added to it.
    const { states } = await batch.round([lots[0]!])
    assert.include(
      states.map(({ kind }) => kind),
      'add_supplier_part',
    )
    for (const step of await made()) {
      const isFirst = step.wanted_by!.includes(lots[0]!)
      assert.strictEqual(step.prepared_again?.round_number, isFirst ? '2' : undefined)
    }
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
