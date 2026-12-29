import { assert, describe, expect, test } from 'vitest'
import { orderTag } from '#/inventory/order-requests.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { onceWaited } from '#test/support/create-answers.ts'
import {
  crash,
  Crash,
  once,
  PRICED,
  orderEffectsFixture,
  ORDER_DRAFT,
  OTHER_SELLER,
  SUPPLIER_PART,
} from '#test/support/order-effects.ts'

useSystemClock()

describe('applying a purchase order', () => {
  test('an order is made, noted, issued, received and completed, each once', async (t) => {
    const f = await orderEffectsFixture(t)
    const run = await f.reserve({
      note: 'Two bags',
      lots: { a: { stock: PRICED }, b: {} },
      finishes: true,
    })

    const result = await run.apply()
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.deepEqual(await f.writes(), [
      '/api/order/po/',
      '/api/note/',
      '/api/order/po-line/',
      '/api/order/po-line/',
      '/api/order/po/<pk>/issue/',
      '/api/order/po/<pk>/receive/',
      '/api/order/po/<pk>/receive/',
      '/api/order/po/<pk>/complete/',
    ])
    const order = await f.onlyOrder()
    assert.strictEqual(order.status_text, 'Complete')
    assert.deepEqual(order.tags, [orderTag(f.source.original_key, ORDER_DRAFT)])
    assert.deepEqual(
      order.lines.map(({ quantity, received }) => [quantity, received]),
      [
        [17, 17],
        [23, 23],
      ],
    )
    assert.lengthOf(await f.fake.items(), 2)
    assert.lengthOf(await f.fake.notes('purchaseorder'), 1)
  })

  describe('creating the order', () => {
    test('one whose reply was lost is found by its tag and used', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      await f.fake.fault('order_create_lost')

      const result = await run.apply()
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      assert.lengthOf(await f.requests('POST', '/api/order/po/'), 1)
      assert.lengthOf((await f.onlyOrder()).lines, 1)
    })

    test('one whose reply names it alone is found by its tag', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      await f.fake.fault('order_malformed')

      assert.strictEqual((await run.apply()).state, 'settled_complete')
      assert.lengthOf(await f.requests('POST', '/api/order/po/'), 1)
    })

    test('one InvenTree has already is used without another create', async (t) => {
      const f = await orderEffectsFixture(t)
      const pk = await f.addTagged()
      const run = await f.reserve()

      const result = await run.apply()
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      assert.lengthOf(await f.requests('POST', '/api/order/po/'), 0)
      const { createIntentId, remotePks } = await run.state('create_order')
      assert.isNotNull(createIntentId)
      assert.deepEqual(remotePks, [pk])
      assert.lengthOf((await f.onlyOrder()).lines, 1)

      await run.recover('create_order', 'verify_effect')
      assert.strictEqual((await run.state('create_order')).verification, 'matches')
    })

    test('a lost one the operator names is known by its tag', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      await expect(
        run.apply({ checkpoint: once('intent_committed', 'create', crash) }),
      ).rejects.toThrow(Crash)
      const other = await f.addTagged({ tags: [] })
      const ours = await f.addTagged()

      await run.recover('create_order', { kind: 'name_record', remotePk: other })
      const { effect_answers: answers } = await run.offer('create_order')
      assert.deepEqual(answers!.check, { ...answers!.check!, found: 'differs', fields: ['tags'] })
      await run.recover('create_order', { kind: 'name_record', remotePk: ours })
      assert.deepEqual(await run.ends('create_order'), ['confirmed'])
    })

    test('one interrupted before it was sent waits for the operator, then is ruled out', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      await expect(
        run.apply({ checkpoint: once('intent_committed', 'create', crash) }),
      ).rejects.toThrow(Crash)

      const looked = await run.recover('create_order', 'verify_effect')
      assert.strictEqual(looked.state, 'recovery_required')
      const { recovery_action: action, effect_answers: answers } = await run.offer('create_order')
      assert.strictEqual(action, 'verify_effect')
      assert.isDefined(answers)

      const ended = await onceWaited(() =>
        run.recover('create_order', { kind: 'settle_not_made', shownPks: [] }),
      )
      assert.notStrictEqual(ended.state, 'recovery_required')
      assert.deepEqual(await run.ends('create_order', 'line', 'issue_order', 'stock'), [
        'create_not_made',
        'none',
        'none',
        'none',
      ])
      for (const step of ['line', 'issue_order', 'stock'] as const) {
        assert.strictEqual((await run.state(step)).ruledOutBy, 'not_made')
      }
      assert.deepEqual(await f.fake.orders(), [])
    })

    test('“nothing was made” finds an order that landed after all', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      await f.fake.fault('order_create_lost')
      const crashed = run.apply({ checkpoint: once('response_received', 'create', crash) })
      await expect(crashed).rejects.toThrow(Crash)

      await onceWaited(() => run.recover('create_order', { kind: 'settle_not_made', shownPks: [] }))
      assert.deepEqual(await run.ends('create_order'), ['confirmed'])
      const ended = await run.resume('line', 'issue_order', 'stock')
      assert.strictEqual(ended.state, 'settled_complete', JSON.stringify(ended))
      assert.lengthOf(await f.fake.orders(), 1)
    })

    test('a refused one rules out everything on it', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve({ note: 'Two bags' })
      await f.fake.setOrderSetting('PURCHASEORDER_REQUIRE_RESPONSIBLE', true)

      await run.apply()
      assert.deepEqual(await run.ends('create_order', 'order_note', 'line', 'stock'), [
        'refused',
        'none',
        'none',
        'none',
      ])
      assert.deepEqual((await run.state('create_order')).refusedFields, ['responsible'])
      assert.strictEqual((await run.state('stock')).ruledOutBy, 'not_made')
      assert.deepEqual(await f.writes(), ['/api/order/po/'])
    })

    test('several with the tag, or one for something else, is never written to', async (t) => {
      const others = {
        order_not_unique: [{}, {}],
        order_differs: [{ supplier: OTHER_SELLER }],
      } as const
      for (const [reason, held] of Object.entries(others)) {
        const f = await orderEffectsFixture(t)
        for (const fields of held) {
          await f.addTagged(fields)
        }
        const run = await f.reserve()

        await run.apply()
        assert.deepEqual(await run.ends('create_order', 'stock'), [reason, 'none'])
        assert.deepEqual(await f.writes(), [])
      }
    })
  })

  describe('adding a line', () => {
    test('one whose reply was lost is found by its reference and received', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      await f.fake.fault('order_line_create_lost')

      const result = await run.apply()
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      assert.lengthOf(await f.requests('POST', '/api/order/po-line/'), 1)
      assert.deepEqual(
        (await f.onlyOrder()).lines.map(({ received }) => received),
        [17],
      )
    })

    test('a refused one isn’t there, and rules out its own lot alone', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve({ lots: { a: {}, b: { line: false } } })
      const losePart = once(
        'before_authorize',
        'create',
        () => f.fake.deleteOwnRecord('supplier', SUPPLIER_PART),
        1,
      )

      await run.apply({ checkpoint: losePart })
      assert.deepEqual(await run.ends('line', 'issue_order', 'stock', 'stockB'), [
        'refused',
        'none',
        'none',
        'confirmed',
      ])
      assert.strictEqual((await run.state('stock')).ruledOutBy, 'not_made')
      assert.deepEqual((await f.onlyOrder()).lines, [])
    })

    test('a line with the lot’s reference is used when equal, and stops the lot when not', async (t) => {
      for (const [quantity, end] of [
        ['17', 'confirmed'],
        ['12', 'order_line_differs'],
      ] as const) {
        const f = await orderEffectsFixture(t)
        await f.addLine(await f.addTagged(), { quantity })
        const run = await f.reserve()

        await run.apply()
        assert.deepEqual(await run.ends('create_order', 'line'), ['confirmed', end])
        assert.lengthOf(await f.requests('POST', '/api/order/po-line/'), 0)
        assert.lengthOf(await f.fake.items(), end === 'confirmed' ? 1 : 0)
      }
    })

    test('a lost one whose order was deleted ends', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      await f.fake.fault('order_line_create_lost')
      const crashed = run.apply({ checkpoint: once('response_received', 'create', crash, 1) })
      await expect(crashed).rejects.toThrow(Crash)
      await f.fake.deleteOrder(String((await f.onlyOrder()).pk))

      await run.recover('line', 'verify_effect')
      assert.deepEqual(await run.ends('line', 'stock'), ['own_record_missing', 'none'])
    })
  })

  describe('issuing and completing', () => {
    test('a lost reply is settled by the order’s status', async (t) => {
      for (const fault of ['order_issue_lost', 'order_complete_lost']) {
        const f = await orderEffectsFixture(t)
        const run = await f.reserve({ finishes: true })
        await f.fake.fault(fault)

        const result = await run.apply()
        assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
        assert.strictEqual((await f.onlyOrder()).status_text, 'Complete')
      }
    })

    test('one interrupted before it was sent is sent again once', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      const stopped = () => run.apply({ checkpoint: once('intent_committed', 'create', crash, 2) })
      await expect(stopped()).rejects.toThrow(Crash)

      await run.recover('issue_order', 'verify_effect')
      assert.strictEqual((await run.offer('issue_order')).recovery_action, 'resend_order_action')
      await run.recover('issue_order', 'resend_order_action')
      const result = await run.resume('stock')
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      assert.strictEqual((await f.onlyOrder()).status_text, 'Placed')
      assert.lengthOf(await f.fake.items(), 1)
    })

    test('one that did nothing twice is left as it is', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      const stop = (skip: number) => ({
        checkpoint: once('intent_committed', 'create', crash, skip),
      })
      await expect(run.apply(stop(2))).rejects.toThrow(Crash)
      await run.recover('issue_order', 'verify_effect')
      const again = await run.select('issue_order', 'resend_order_action')
      await expect(run.apply({ recoveryIds: [again], ...stop(0) })).rejects.toThrow(Crash)
      await run.recover('issue_order', 'verify_effect')

      assert.strictEqual((await run.offer('issue_order')).recovery_action, 'leave_order_as_is')
      await run.recover('issue_order', 'leave_order_as_is')
      assert.deepEqual(await run.ends('issue_order', 'stock'), ['order_left_as_is', 'none'])
      assert.strictEqual((await run.state('stock')).ruledOutBy, 'not_made')
      assert.lengthOf(await f.fake.items(), 0)
    })

    test('one someone did first is confirmed without a send', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      const issue = async () => f.fake.changeOrder(String((await f.onlyOrder()).pk), 'issue')

      const result = await run.apply({ checkpoint: once('result_committed', 'create', issue, 1) })
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      assert.notInclude(await f.writes(), '/api/order/po/<pk>/issue/')
      assert.deepEqual(await run.ends('issue_order', 'stock'), ['confirmed', 'confirmed'])
    })

    test('an order someone cancelled is written to no more', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve()
      const cancel = async () => f.fake.changeOrder(String((await f.onlyOrder()).pk), 'cancel')

      await run.apply({ checkpoint: once('result_committed', 'create', cancel, 1) })
      assert.deepEqual(await run.ends('line', 'issue_order', 'stock'), [
        'confirmed',
        'order_status_changed',
        'none',
      ])
      assert.deepEqual((await run.state('issue_order')).existingRecord, {
        pk: String((await f.onlyOrder()).pk),
        value: 'Cancelled',
      })
    })

    test('a completion InvenTree refuses for a line left over leaves the order open', async (t) => {
      const f = await orderEffectsFixture(t)
      const run = await f.reserve({ finishes: true })
      const another = async () => {
        await f.addLine(String((await f.onlyOrder()).pk), { reference: 'By hand' })
      }

      const result = await run.apply({
        checkpoint: once('result_committed', 'create', another, 2),
      })
      assert.notStrictEqual(result.state, 'recovery_required')
      assert.deepEqual(await run.ends('stock', 'complete_order'), ['confirmed', 'refused'])
      assert.strictEqual((await f.onlyOrder()).status_text, 'Placed')
    })
  })
})
