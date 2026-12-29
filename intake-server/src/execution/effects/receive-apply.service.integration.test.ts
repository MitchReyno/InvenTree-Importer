import { assert, describe, expect, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { onceWaited } from '#test/support/create-answers.ts'
import { crash, Crash, once, orderEffectsFixture, PRICED } from '#test/support/order-effects.ts'

useSystemClock()

describe('receiving a lot on its order', () => {
  /** A round of one lot, with what changes InvenTree just before its receive is sent. */
  async function receiving(t: TestContext, fields: Parameters<OrderFixture['reserve']>[0] = {}) {
    const f = await orderEffectsFixture(t)
    const run = await f.reserve(fields)
    const order = async () => String((await f.onlyOrder()).pk)
    const line = async () => String((await f.onlyOrder()).lines[0]!.pk)
    const byHand = async (quantity: string) =>
      f.fake.receiveByHand({
        order: await order(),
        line: await line(),
        location: '43',
        quantity,
        barcode: 'by-hand',
      })
    /** The receive is the fourth write: the order, the line and the issue come first. */
    const beforeReceive = (act: () => unknown) => once('intent_committed', 'create', act, 3)
    /** The issue's own check is the round's first. */
    const afterIssue = (act: () => unknown) => once('result_committed', 'verify', act)
    return { f, run, order, line, byHand, beforeReceive, afterIssue }
  }
  type OrderFixture = Awaited<ReturnType<typeof orderEffectsFixture>>

  const receives = async (f: OrderFixture) =>
    (await f.writes()).filter((path) => path.endsWith('/receive/')).length

  test('its item has the lot’s own details, and is counted in pieces', async (t) => {
    const f = await orderEffectsFixture(t)
    const stock = {
      quantity: '20',
      details: { ...PRICED.details, batch: '9402', packaging: 'Tube', status: '50', notes: 'Bent' },
      tags: ['NOS'],
    }
    await f.fake.packSupplierPart('5601', 10)
    const run = await f.reserve({ lots: { a: { packSize: '10', stock } } })

    const result = await run.apply()
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.deepEqual(
      (await f.onlyOrder()).lines.map(({ quantity, received }) => [quantity, received]),
      [[2, 2]],
    )
    const [item] = await f.fake.items()
    assert.strictEqual(Number(item!.quantity), 20)
    assert.isNotNull(item!.barcode_hash)
    assert.deepEqual(await f.fake.itemTags(item!.pk), ['NOS'])
    assert.lengthOf(await f.fake.notes(), 1)
    assert.notInclude(await f.writes(), '/api/barcode/link/')
  })

  test('one whose reply was lost is found by the lot’s barcode', async (t) => {
    const { f, run } = await receiving(t)
    await f.fake.fault('order_receive_lost')

    const result = await run.apply()
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.strictEqual(await receives(f), 1)
    assert.lengthOf(await f.fake.items(), 1)
  })

  test('one interrupted before it was sent is sent once more', async (t) => {
    const { f, run, beforeReceive } = await receiving(t)
    await expect(run.apply({ checkpoint: beforeReceive(crash) })).rejects.toThrow(Crash)

    await run.recover('stock', 'verify_effect')
    assert.strictEqual((await run.offer('stock')).recovery_action, 'resend_receive')
    assert.isUndefined((await run.offer('stock')).effect_answers)
    const result = await run.recover('stock', 'resend_receive')
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.lengthOf(await f.fake.items(), 1)
  })

  test('one that landed late is found when it is about to be sent again', async (t) => {
    for (const fault of ['', 'order_receive_raced']) {
      const { f, run, order, line, beforeReceive } = await receiving(t)
      await expect(run.apply({ checkpoint: beforeReceive(crash) })).rejects.toThrow(Crash)
      await run.recover('stock', 'verify_effect')
      const again = await run.select('stock', 'resend_receive')
      const { barcode } = f.stock('a')
      const receipt = { order: await order(), line: await line(), location: '43', quantity: '17' }
      await f.fake.fault(fault)

      // The first receive lands after the last look, so InvenTree refuses the second.
      const land = () => f.fake.receiveByHand({ ...receipt, barcode })
      const result = await run.apply({
        recoveryIds: [again],
        checkpoint: once('intent_committed', 'create', land),
      })
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      assert.deepEqual(await run.ends('stock'), ['confirmed'])
      assert.lengthOf(await f.fake.items(), 1)
    }
  })

  test('one never found after its second send ends once five minutes have passed', async (t) => {
    const { f, run, beforeReceive } = await receiving(t)
    await expect(run.apply({ checkpoint: beforeReceive(crash) })).rejects.toThrow(Crash)
    await run.recover('stock', 'verify_effect')
    const again = await run.select('stock', 'resend_receive')
    const resend = run.apply({
      recoveryIds: [again],
      checkpoint: once('intent_committed', 'create', crash),
    })
    await expect(resend).rejects.toThrow(Crash)
    await run.recover('stock', 'verify_effect')
    assert.strictEqual((await run.offer('stock')).recovery_action, 'verify_effect')

    await onceWaited(async () => {
      assert.strictEqual((await run.offer('stock')).recovery_action, 'settle_not_received')
      await run.recover('stock', 'settle_not_received')
    })
    assert.deepEqual(await run.ends('stock'), ['create_not_made'])
    assert.lengthOf(await f.fake.items(), 0)
  })

  test('a lost one ends when someone else received its line', async (t) => {
    const { f, run, byHand, beforeReceive } = await receiving(t)
    await expect(run.apply({ checkpoint: beforeReceive(crash) })).rejects.toThrow(Crash)
    await byHand('17')

    await run.recover('stock', 'verify_effect')
    assert.deepEqual(await run.ends('stock'), ['order_line_received'])
    assert.strictEqual(await receives(f), 0)
  })

  test('nothing is received once InvenTree is not as it was approved', async (t) => {
    const changes: [string, string, (f: Awaited<ReturnType<typeof receiving>>) => unknown][] = [
      ['line received', 'order_line_received', ({ byHand }) => byHand('5')],
      [
        'line changed',
        'order_line_differs',
        async ({ f, line }) => f.fake.editOrderLine(await line(), '12'),
      ],
      [
        'order on hold',
        'order_status_changed',
        async ({ f, order }) => f.fake.changeOrder(await order(), 'hold'),
      ],
      [
        'automatic completion on',
        'order_settings_changed',
        ({ f }) => f.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', true),
      ],
      [
        'prices converted',
        'order_settings_changed',
        ({ f }) => f.fake.setOrderSetting('PURCHASEORDER_CONVERT_CURRENCY', true),
      ],
    ]
    for (const [name, reason, change] of changes) {
      const round = await receiving(t, { lots: { a: { stock: PRICED } } })
      const { f, run, afterIssue } = round

      await run.apply({ checkpoint: afterIssue(() => change(round)) })
      assert.deepEqual(await run.ends('issue_order', 'stock'), ['confirmed', reason], name)
      assert.strictEqual(await receives(f), 0, name)
    }
  })

  test('a lost one is not sent again once InvenTree is not as it was approved', async (t) => {
    const changes: [string, (f: Awaited<ReturnType<typeof receiving>>) => unknown][] = [
      ['order_line_differs', async ({ f, line }) => f.fake.editOrderLine(await line(), '40')],
      [
        'order_settings_changed',
        ({ f }) => f.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', true),
      ],
    ]
    for (const [reason, change] of changes) {
      const round = await receiving(t)
      const { f, run, beforeReceive } = round
      await expect(run.apply({ checkpoint: beforeReceive(crash) })).rejects.toThrow(Crash)
      await run.recover('stock', 'verify_effect')
      await change(round)

      await run.recover('stock', 'resend_receive')
      assert.deepEqual(await run.ends('stock'), ['unknown'], 'the first may still land')
      await onceWaited(() => run.recover('stock', 'resend_receive'))
      assert.deepEqual(await run.ends('stock'), [reason])
      assert.strictEqual(await receives(f), 0)
      assert.strictEqual((await f.snapshot(run.runId)).state, 'settled_incomplete')
    }
  })

  test('one that landed is this lot’s though its order was deleted since', async (t) => {
    const { f, run, order, line, beforeReceive } = await receiving(t)
    await expect(run.apply({ checkpoint: beforeReceive(crash) })).rejects.toThrow(Crash)
    const { barcode } = f.stock('a')
    const receipt = { order: await order(), line: await line(), location: '43', quantity: '17' }
    await f.fake.receiveByHand({ ...receipt, barcode })
    await f.fake.deleteOrder(receipt.order)

    await run.recover('stock', 'verify_effect')
    assert.deepEqual(await run.ends('stock'), ['confirmed'])
  })

  test('an order or line deleted before the receive rules it out', async (t) => {
    for (const gone of ['order', 'line'] as const) {
      const { f, run, order, line, afterIssue } = await receiving(t)
      const remove = async () =>
        gone === 'order' ? f.fake.deleteOrder(await order()) : f.fake.deleteOrderLine(await line())

      await run.apply({ checkpoint: afterIssue(remove) })
      const stock = await run.state('stock')
      assert.isTrue(stock.targetDeleted, `${gone}: ${JSON.stringify(stock)}`)
      assert.strictEqual(await receives(f), 0)
    }
  })

  test('automatic completion is accepted when it was on at approval', async (t) => {
    const { f, run } = await receiving(t, { autoComplete: true, finishes: true })
    await f.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', true)

    const result = await run.apply()
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.strictEqual((await f.onlyOrder()).status_text, 'Complete')
    assert.notInclude(await f.writes(), '/api/order/po/<pk>/complete/')
  })

  test('stock can name its order without being received', async (t) => {
    const f = await orderEffectsFixture(t)
    const run = await f.reserve({ receiving: 'link', lots: { a: {}, b: { line: false } } })

    const result = await run.apply()
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const order = await f.onlyOrder()
    assert.deepEqual([order.status_text, order.lines[0]!.received], ['Pending', 0])
    const [linked, plain] = (await f.requests('POST', '/api/stock/')).map(
      ({ body }) => JSON.parse(body.toString('utf8')) as Record<string, unknown>,
    )
    assert.include(linked, {
      purchase_order: String(order.pk),
      supplier_part: '5601',
      use_pack_size: false,
    })
    assert.strictEqual(plain!.purchase_order, String(order.pk))
    assert.doesNotHaveAnyKeys(plain, ['supplier_part', 'use_pack_size'])
    assert.strictEqual(await receives(f), 0)
  })

  test('linked stock stops when someone received its line', async (t) => {
    const { f, run, byHand } = await receiving(t, { receiving: 'link' })
    const receive = async () => {
      await f.fake.changeOrder(String((await f.onlyOrder()).pk), 'issue')
      await byHand('17')
    }

    await run.apply({ checkpoint: once('result_committed', 'create', receive, 1) })
    assert.deepEqual(await run.ends('line', 'stock'), ['confirmed', 'order_line_received'])
    assert.lengthOf(await f.requests('POST', '/api/stock/'), 0)
  })

  test('a second round adds to the order the first one made', async (t) => {
    const f = await orderEffectsFixture(t)
    const first = await f.reserve({ lots: { a: {} } })
    assert.strictEqual((await first.apply()).state, 'settled_complete')
    const prior = await first.prior()

    const second = await f.reserve({ prior, status: 'placed', lots: { b: {} }, finishes: true })
    const result = await second.apply()
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const order = await f.onlyOrder()
    assert.strictEqual(order.status_text, 'Complete')
    assert.deepEqual(
      order.lines.map(({ received }) => received),
      [17, 23],
    )
    assert.lengthOf(await f.requests('POST', '/api/order/po/'), 1)
  })

  test('checking what a round made finds it as it was made', async (t) => {
    const f = await orderEffectsFixture(t)
    const run = await f.reserve({ note: 'Two bags', finishes: true })
    await run.apply()
    const steps = ['create_order', 'order_note', 'line', 'issue_order', 'stock', 'complete_order']
    for (const step of steps as (keyof typeof f.keys)[]) {
      await run.recover(step, 'verify_effect')
      assert.strictEqual((await run.state(step)).verification, 'matches', step)
    }
    assert.strictEqual((await f.snapshot(run.runId)).state, 'settled_complete')
  })
})
