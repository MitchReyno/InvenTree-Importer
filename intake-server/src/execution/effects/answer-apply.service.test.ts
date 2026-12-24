import { assert, describe, expect, test, type TestContext } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { RUN, type FakeExecutor } from '#test/support/fake-executor.ts'
import { createdText, onCreate, type Fields, type Instead } from '#test/support/fake-inventory.ts'
import type { NewRecords } from '#test/support/new-records-plan.ts'
import type { GivenAnswer } from './create-answers.ts'

const MINUTE = 60_000
/** The stock line of a plan that only makes stock, as `/4` sends it. */
const LINE = { part: EXISTING_PART, location: '43', quantity: 2.5 }

interface Lost extends Pick<FakeExecutor, 'heldStock'> {
  records?: NewRecords
  /** The kind whose create is lost, and the run's key for it. */
  kind?: string
  instead?: Instead
}

/** A run whose first create of `kind` was sent and got no answer, at the clock's start. */
async function lostRun(
  t: TestContext,
  {
    records = { version: 4, makes: 'stock' },
    kind = 'create_stock',
    instead,
    heldStock,
  }: Lost = {},
) {
  const time = manualClock()
  useClock(t, time.clock)
  // A drop loses the reply after the fake carried the create out; `unmake` takes the record back.
  const lost = onCreate(kind, 'drop')
  const run = await newRecordsRun(records, (call) => instead?.(call) ?? lost(call), { heldStock })
  assert.strictEqual((await run.apply()).state, 'recovery_required')
  const key = (await run.states()).find((state) => state.certainty === 'unknown')!.operationKey
  const sent = run.inventory.writes().length

  return {
    ...run,
    key,
    time,
    own: () => run.state(key),
    /** Removes the record the lost create made, as if InvenTree never got the request. */
    unmake: () =>
      [...run.inventory.records.keys()].forEach((name) => run.inventory.records.delete(name)),
    /** An item someone added in InvenTree by hand, equal to the line unless `fields` says. */
    addStock: (pk: string, fields: Fields = {}) =>
      run.inventory.records.set(`create_stock:${pk}`, {
        pk,
        ...LINE,
        batch: '',
        creation_date: createdText(time.clock.wallNow()),
        ...fields,
      }),
    async answer(answer: GivenAnswer) {
      const result = await run.apply([await run.recover(key, answer)])
      assert.lengthOf(run.inventory.writes(), sent, 'an answer sends nothing')
      return result
    },
  }
}

const notMade = (...shownPks: string[]): GivenAnswer => ({ kind: 'settle_not_made', shownPks })
const found = (remotePk: string): GivenAnswer => ({ kind: 'name_record', remotePk })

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

  describe('“nothing was made”', () => {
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
      await expect(run.recover(run.key, 'resume_effect')).rejects.toThrow(
        'effect_conflict_recorded',
      )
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
        [0, 25, 50, 75].map((offset) => ['listNewestStock', { part: EXISTING_PART, offset }]),
      )
      assert.deepInclude(await run.own(), { conflict: 'create_not_made' })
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
