import { assert, describe, expect, test } from 'vitest'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import type { Reply } from '#test/support/fake-inventory.ts'
import { found, lostRun, notMade } from '#test/support/lost-run.ts'
import { INVALID_CHOICE } from '#test/fixtures/inventree-1.5.0-shared.ts'

const MINUTE = 60_000

describe('answer-apply.service “nothing was made”', () => {
  test('is refused until five minutes after the send', async (t) => {
    const run = await lostRun(t)
    run.unmake()
    await expect(run.answer(notMade())).rejects.toThrow('effect_answer_not_offered')

    run.time.advance(6 * MINUTE)
    const { state } = await run.answer(notMade())

    assert.strictEqual(state, 'settled_incomplete')
    assert.isNull(run.tables.executor_guard![0]!.active_run, 'it frees its source')
    assert.deepInclude(await run.own(), {
      certainty: 'none',
      conflict: 'create_not_made',
      remotePks: [],
    })
    assert.strictEqual((await run.state(run.keys.newLink)).ruledOutBy, 'not_made')
    assert.isNull((await run.state(run.keys.stock)).ruledOutBy)
    await expect(run.recover(run.key, 'resume_effect')).rejects.toThrow('effect_conflict_recorded')
  })

  test('a create that isn’t stock settles without a read', async (t) => {
    const run = await lostRun(t, { records: { makes: 'part' }, kind: 'create_part' })
    run.time.advance(6 * MINUTE)
    const before = run.inventory.calls.length

    await run.answer(notMade())

    assert.lengthOf(run.inventory.calls, before)
    assert.deepInclude(await run.own(), { conflict: 'create_not_made' })
  })

  test('is contradicted by an equal item, until the operator says it isn’t the one', async (t) => {
    const run = await lostRun(t)
    run.time.advance(6 * MINUTE)
    run.addStock('7201')
    run.addStock('7202', { quantity: 9 })

    assert.strictEqual((await run.answer(notMade())).state, 'recovery_required')

    const facts = async () => (await run.own()).answerFacts!
    assert.sameMembers(
      (await facts()).matchingStock.map(({ pk }) => pk),
      ['7101', '7201'],
    )
    assert.deepInclude(
      (await facts()).matchingStock.find(({ pk }) => pk === '7201'),
      {
        quantity: '2.5',
        location: '43',
        created: '2026-01-01 00:06',
      },
    )
    await expect(run.answer(notMade())).rejects.toThrow('matching_stock_changed')
    await expect(run.answer(notMade('7101'))).rejects.toThrow('matching_stock_changed')

    // Another equal item added since contradicts again.
    run.addStock('7203')
    await run.answer(notMade('7201', '7101'))
    assert.deepEqual(
      (await facts()).matchingStock.map(({ pk }) => pk),
      ['7203'],
    )
    await run.answer(notMade('7203'))

    assert.deepInclude(await run.own(), { conflict: 'create_not_made' })
    assert.strictEqual(
      run.tables.executor_supported_recovery!.at(-1)!.ruled_out_pks,
      '{"7101","7201","7203"}',
      'every item ruled out so far is kept',
    )
  })

  test('stock proven older, or another step’s, contradicts nothing', async (t) => {
    const run = await lostRun(t, { heldStock: [['7300']] })
    run.unmake()
    run.addStock('7300')
    run.addStock('7301', { creation_date: '2025-12-31 11:53' })
    run.time.advance(6 * MINUTE)

    await run.answer(notMade())

    assert.deepInclude(await run.own(), { conflict: 'create_not_made' })
    const read = run.inventory.calls.filter(([method]) => method === 'readSupported')
    assert.isEmpty(read)
  })

  test('looks through the newest hundred items, a page at a time', async (t) => {
    const run = await lostRun(t)
    run.unmake()
    run.time.advance(6 * MINUTE)
    for (let n = 0; n < 130; n += 1) {
      run.addStock(String(8000 + n), { quantity: 9 })
    }

    await run.answer(notMade())

    assert.deepEqual<unknown>(
      run.inventory.calls.filter(([method]) => method === 'listNewestStock'),
      [0, 25, 50, 75].map((offset) => [
        'listNewestStock',
        { part: EXISTING_PART, createdAfter: '2025-12-31', offset },
      ]),
    )
    assert.deepInclude(await run.own(), { conflict: 'create_not_made' })
  })

  test('settles once InvenTree says the Part is deleted, since its stock went with it', async (t) => {
    const partRead = { reply: undefined as Reply | undefined }
    const run = await lostRun(t, {
      instead: ([method, read]) =>
        method === 'read' && (read as { kind: string }).kind === 'get_part'
          ? partRead.reply
          : undefined,
    })
    run.time.advance(6 * MINUTE)
    run.inventory.deletePart(EXISTING_PART)
    const route = { detail: 'Not found.' }
    for (const reply of [
      { status: 503, body: {} },
      { status: 404, body: route },
      { status: 404, body: { detail: 'No StockItem matches the given query.' } },
      { status: 200, body: { pk: EXISTING_PART } },
    ]) {
      partRead.reply = reply
      assert.strictEqual((await run.answer(notMade())).state, 'recovery_required')
      assert.isTrue((await run.own()).answerFacts!.stockUnread)
    }
    partRead.reply = undefined

    await run.answer(notMade())

    assert.deepInclude(await run.own(), { certainty: 'none', conflict: 'create_not_made' })
  })

  test('a Part deleted between two pages of its stock leaves nothing to look through', async (t) => {
    const run = await lostRun(t, {
      instead: ([method, input]) => {
        if (method === 'listNewestStock' && (input as { offset: number }).offset === 25) {
          run.inventory.deletePart(EXISTING_PART)
          return { status: 400, body: { part: [INVALID_CHOICE] } }
        }
        return undefined
      },
    })
    run.time.advance(6 * MINUTE)
    for (let n = 0; n < 30; n += 1) {
      run.addStock(String(8000 + n))
    }

    await run.answer(notMade())

    assert.deepInclude(await run.own(), { conflict: 'create_not_made' })
  })

  test('an item in its Part’s default location contradicts it, though none was asked for', async (t) => {
    const run = await lostRun(t, {
      records: { version: 4, makes: 'stock', unplaced: true },
      defaultLocation: '55',
    })
    run.time.advance(6 * MINUTE)

    await run.answer(notMade())

    const [item] = (await run.own()).answerFacts!.matchingStock
    assert.deepInclude(item, { pk: '7101', location: '55' })
    await run.answer(found('7101'))
    assert.deepInclude(await run.own(), { certainty: 'confirmed', remotePks: ['7101'] })
  })

  test('items with no creation date don’t hide the one a create made', async (t) => {
    const run = await lostRun(t)
    run.time.advance(6 * MINUTE)
    for (let n = 0; n < 100; n += 1) {
      run.addStock(String(8000 + n), { creation_date: null })
    }

    await run.answer(notMade())

    const { matchingStock } = (await run.own()).answerFacts!
    assert.deepEqual(
      matchingStock.map(({ pk }) => pk),
      ['7101'],
    )
  })

  test('settles nothing when a stock read fails, and says so', async (t) => {
    const broken = { method: '', reply: { status: 503, body: {} } }
    const run = await lostRun(t, {
      instead: ([method]) => (method === broken.method ? broken.reply : undefined),
    })
    run.time.advance(6 * MINUTE)
    for (const [method, reply] of [
      ['listNewestStock', { status: 503, body: {} }],
      ['listNewestStock', { status: 200, body: { detail: 'Not a list' } }],
      ['readSupported', { status: 503, body: {} }],
      ['readSupported', { status: 200, body: { pk: 'another' } }],
    ] as const) {
      Object.assign(broken, { method, reply })
      assert.strictEqual((await run.answer(notMade())).state, 'recovery_required')
      const own = await run.own()
      assert.isNull(own.conflict)
      assert.isTrue(own.answerFacts!.stockUnread)
    }
    broken.method = ''
    await run.answer(notMade())
    assert.isFalse((await run.own()).answerFacts!.stockUnread)
  })
})
