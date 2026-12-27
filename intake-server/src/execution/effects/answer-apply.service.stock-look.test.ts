import { assert, describe, test } from 'vitest'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import type { Reply } from '#test/support/fake-inventory.ts'
import { lostRun, notMade } from '#test/support/lost-run.ts'
import { INVALID_CHOICE } from '#test/fixtures/inventree-1.5.0-shared.ts'

const MINUTE = 60_000

describe('answer-apply.service look through a Part’s stock', () => {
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
