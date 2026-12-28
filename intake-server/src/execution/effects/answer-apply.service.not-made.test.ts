import { assert, describe, expect, test } from 'vitest'
import { found, lostRun, notMade } from '#test/support/lost-run.ts'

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
})
