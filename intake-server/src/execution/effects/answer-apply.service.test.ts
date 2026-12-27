import { assert, describe, expect, test } from 'vitest'
import { RUN } from '#test/support/fake-executor.ts'
import { onCreate } from '#test/support/fake-inventory.ts'
import { found, lostRun, notMade } from '#test/support/lost-run.ts'
import type { GivenAnswer } from './create-answers.ts'

const MINUTE = 60_000

describe('answer-apply.service', () => {
  describe('“I found it”', () => {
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

  describe('“keep it as it is”', () => {
    test('settles with the record the check showed, and rules out what needs it', async (t) => {
      const run = await lostRun(t)
      run.addStock('7201', { quantity: 9 })
      const keep: GivenAnswer = { kind: 'keep_as_found', remotePk: '7201' }
      await expect(run.answer(keep)).rejects.toThrow('effect_answer_not_offered')
      await run.answer(found('7201'))
      await expect(run.answer({ ...keep, remotePk: '7101' })).rejects.toThrow(
        'effect_answer_not_offered',
      )
      const before = run.inventory.calls.length

      assert.strictEqual((await run.answer(keep)).state, 'settled_incomplete')

      assert.lengthOf(run.inventory.calls, before, 'it reads nothing')
      assert.deepInclude(await run.own(), {
        certainty: 'none',
        conflict: 'record_kept_as_found',
        remotePks: ['7201'],
      })
      assert.strictEqual((await run.state(run.keys.newLink)).ruledOutBy, 'kept_as_found')
    })

    test('keeps nothing once a later check read another record', async (t) => {
      const run = await lostRun(t)
      run.addStock('7201', { quantity: 9 })
      run.addStock('7301', { quantity: 8 })
      await run.answer(found('7201'))
      const id = await run.recover(run.key, { kind: 'keep_as_found', remotePk: '7201' })
      await run.answer(found('7301'))

      await run.apply([id])

      assert.deepInclude(await run.own(), { certainty: 'unknown', conflict: null, remotePks: [] })
    })

    test('settles a known record that was changed before it was confirmed', async (t) => {
      const run = await lostRun(t, {
        records: { makes: 'part' },
        kind: 'none',
        instead: onCreate('create_part', { status: 201, body: { pk: '8101' } }),
      })
      run.inventory.records.set('create_part:8101', { pk: '8101', name: 'Renamed' })
      await run.answer('verify_effect' as never)
      const { check } = (await run.own()).answerFacts!
      assert.strictEqual(check!.found, 'differs')
      assert.include(check!.fields, 'name')

      await run.answer({ kind: 'keep_as_found', remotePk: '8101' })

      assert.deepInclude(await run.own(), {
        certainty: 'none',
        conflict: 'record_kept_as_found',
        remotePks: ['8101'],
      })
    })
  })

  test('a cancellation after the answer was given stops it settling anything', async (t) => {
    const run = await lostRun(t, { records: { makes: 'part' }, kind: 'create_part' })
    run.time.advance(6 * MINUTE)
    const id = await run.recover(run.key, notMade())
    run.tables.executor_cancel!.push({ id: '1', run_id: RUN.runId, actor_id: RUN.actorId })

    await run.apply([id])

    assert.isNull((await run.own()).conflict)
  })

  test('a create a crash interrupted takes an answer once it is closed as lost', async (t) => {
    const run = await lostRun(t, { records: { makes: 'part' }, kind: 'create_part' })
    const { createIntentId } = await run.own()
    for (const table of ['executor_supported_result', 'executor_supported_effect']) {
      run.tables[table] = run.tables[table]!.filter((row) => row.intent_id !== createIntentId)
    }

    await run.answer(found('8101'))

    assert.deepInclude(await run.own(), { certainty: 'confirmed', remotePks: ['8101'] })
    assert.deepInclude(
      run.tables.executor_supported_result!.find((row) => row.intent_id === createIntentId),
      { outcome: 'transport_loss' },
    )
  })
})
