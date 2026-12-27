import { assert, describe, expect, test } from 'vitest'
import { found, lostRun } from '#test/support/lost-run.ts'

describe('answer-apply.service “I found it”', () => {
  test('confirms the create with the record named, once it equals what was sent', async (t) => {
    const run = await lostRun(t)

    const { state } = await run.answer(found('7101'))

    assert.deepInclude(await run.own(), {
      certainty: 'confirmed',
      remotePks: ['7101'],
      verification: 'matches',
    })
    assert.strictEqual(state, 'settled_incomplete', 'the other steps can be resumed')
    const link = await run.recover(run.keys.newLink, 'resume_effect')
    await run.apply([link])
    assert.deepInclude(await run.state(run.keys.newLink), { certainty: 'confirmed' })
  })

  test('attaches nothing while it differs, is elsewhere, missing or unreadable', async (t) => {
    const run = await lostRun(t, {
      instead: ([method, , pk]) =>
        method === 'readSupported' && pk === '503' ? { status: 503, body: {} } : undefined,
    })
    run.addStock('7201', { quantity: 9, batch: 'A' })
    run.addStock('7202', { part: '999' })
    for (const [pk, check] of [
      ['7201', { found: 'differs', fields: ['quantity'] }],
      ['7202', { found: 'elsewhere', fields: ['part'] }],
      ['7999', { found: 'missing', fields: [] }],
      ['503', { found: 'unreadable', fields: [] }],
    ] as const) {
      assert.strictEqual((await run.answer(found(pk))).state, 'recovery_required')
      const own = await run.own()
      assert.deepInclude(own, { certainty: 'unknown', remotePks: [], conflict: null })
      const { intentId: _read, ...seen } = own.answerFacts!.check!
      assert.deepEqual<unknown>(seen, { remotePk: pk, ...check })
    }
    // The missing one's 404 says nothing of the item an ID may be given later.
    assert.isFalse((await run.own()).recordDeleted)
  })

  test('refuses a record another step has, and stock older than the send', async (t) => {
    const run = await lostRun(t, { heldStock: [['7300']] })
    run.addStock('7300')
    run.addStock('7301', { creation_date: '2025-12-31 11:53' })
    for (const pk of ['7300', '7301']) {
      await run.answer(found(pk))
      assert.deepInclude(await run.own(), { certainty: 'unknown', remotePks: [] })
      assert.deepInclude((await run.own()).answerFacts!.check, { remotePk: pk, found: 'older' })
    }
  })

  test('an ID another effect took after the answer was given isn’t recorded', async (t) => {
    const run = await lostRun(t)
    const id = await run.recover(run.key, found('7101'))
    run.tables.executor_supported_effect!.push({
      intent_id: 'other',
      run_id: 'other',
      operation_key: 'other',
      certainty: 'confirmed',
      remote_pks: ['7101'],
    })
    run.tables.executor_supported_operation!.push({
      run_id: 'other',
      operation_key: 'other',
      kind: 'create_stock',
    })

    await run.apply([id])

    assert.deepInclude(await run.own(), { certainty: 'unknown', verification: null })
    await expect(run.recover(run.key, found('7101'))).rejects.toThrow('record_already_attributed')
  })

  test('confirms a lost upload by the file it holds', async (t) => {
    const run = await lostRun(t, {
      records: { makes: 'file' },
      kind: 'none',
      instead: ([method]) => (method === 'sendPartAttachment' ? 'drop' : undefined),
    })

    await run.answer(found('13001'))

    assert.deepInclude(await run.own(), { certainty: 'confirmed', remotePks: ['13001'] })
  })
})
