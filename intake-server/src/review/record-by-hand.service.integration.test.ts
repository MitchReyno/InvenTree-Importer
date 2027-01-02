import type { UUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import { roundNeed, type HandAnswerDto, type ManualRunDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { splitLot } from '#test/support/lot-flags.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE } from '#test/support/rounds.ts'

useSystemClock()

const { tolerance } = PART_144
const ACME = '00000000-0000-4000-8000-00000000ac3e'

/** A round that added its lot, but not its change of a value that InvenTree no longer matched. */
async function unmadeChange(t: TestContext) {
  const batch = await releasedBatch(t)
  const { accepted, approved, apply, fixture, prepared, setValue, valueChange } = batch
  await accepted(valueChange(tolerance, '1%'))
  const runId = await approved(await prepared())
  await setValue(tolerance, '2%')
  await apply(runId)

  const read = async () => {
    const { status, value } = await fixture.http(`/runs/${runId}`)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value as ManualRunDto
  }
  const change = async () =>
    (await read()).supported_effects!.find(({ kind }) => kind === 'parameter_change')!
  const say = async (answer: HandAnswerDto | null, fields: object = {}, key?: UUID) => {
    const [{ revision }, { operation_key }] = [await read(), await change()]
    const input = { expected_run_revision: revision, effect_key: operation_key, answer, ...fields }
    const { status, value } = await fixture.http(`/runs/${runId}/hand-record`, input, key)
    return status === 200 ? status : [status, value.code]
  }
  return { ...batch, runId, read, change, say }
}

describe('record-by-hand.service', () => {
  test('an answer is kept with who gave it and when, and asks nothing of InvenTree', async (t) => {
    const { change, fixture, read, runId, say } = await unmadeChange(t)
    assert.strictEqual(roundNeed(await read()), 'not_made')
    assert.deepEqual((await change()).hand_answers, ['done', 'nothing_to_do'])
    const inventory = async () => {
      const { rows } = await fixture.db.pool.query(
        `SELECT (SELECT count(*) FROM executor_supported_intent)::int AS intents,
                (SELECT data FROM fake_parameter WHERE pk = $1) AS held`,
        [tolerance.pk],
      )
      return rows[0]
    }
    const before = await inventory()
    const key = '00000000-0000-4000-8000-00000000aaaa'

    assert.strictEqual(await say('done', {}, key), 200)
    assert.strictEqual(await say('done', {}, key), 200)

    const answered = await change()
    assert.strictEqual(answered.hand_record!.answer, 'done')
    assert.strictEqual(answered.conflict, 'existing_value_changed')
    assert.isNull(roundNeed(await read()))
    assert.deepEqual(await inventory(), before)
    const { rows } = await fixture.db.pool.query(
      'SELECT run_id::text, actor_id::text, created_at FROM manual_hand_record',
    )
    assert.deepEqual(rows, [
      {
        run_id: runId,
        actor_id: fixture.identity.actor,
        created_at: new Date(answered.hand_record!.answered_at),
      },
    ])
  })

  test('two windows that answer at once leave one answer', async (t) => {
    const { change, say } = await unmadeChange(t)
    const said = await Promise.all([say('done'), say('nothing_to_do')])
    assert.sameDeepMembers(said, [200, [409, 'hand_answer_not_offered']])
    assert.strictEqual(
      (await change()).hand_record!.answer,
      said[0] === 200 ? 'done' : 'nothing_to_do',
    )
  })

  test('what isn’t offered is refused', async (t) => {
    const { a, say } = await unmadeChange(t)
    assert.deepEqual(await say(null), [409, 'hand_record_not_found'])
    assert.deepEqual(await say('done', { effect_key: a }), [409, 'hand_answer_not_offered'])
    assert.deepEqual(await say('done', { expected_run_revision: '1' }), [412, 'revision_conflict'])
  })

  test('a change only an excluded lot could send again takes an answer until it is included', async (t) => {
    const batch = await releasedBatch(t)
    const { a, b, accepted, apply, approved, fixture, prepared, price, setValue, valueChange } =
      batch
    await accepted(valueChange(tolerance, '1%'))
    await accepted(valueChange(tolerance, '1%', { lot_id: b }))
    await price(REFUSED_PRICE, b)
    const runId = await approved(await prepared([a, b]))
    await setValue(tolerance, '2%')
    await apply(runId)
    const read = async () => {
      const run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
      return { run, step: run.supported_effects!.find(({ kind }) => kind === 'parameter_change')! }
    }
    assert.notProperty((await read()).step, 'hand_answers')

    await accepted({ kind: 'lot_exclusion', lot_id: b, reason: 'Counted twice' })
    const { run, step } = await read()
    assert.strictEqual(roundNeed(run), 'not_made')
    assert.deepEqual(step.hand_answers, ['done', 'nothing_to_do'])
    const { status } = await fixture.http(`/runs/${runId}/hand-record`, {
      expected_run_revision: run.revision,
      effect_key: step.operation_key,
      answer: 'done',
    })
    assert.strictEqual(status, 200)
    assert.isNull(roundNeed((await read()).run))

    await accepted({ kind: 'lot_exclusion', lot_id: b, reason: null })
    const included = await read()
    assert.strictEqual(roundNeed(included.run), 'not_made')
    assert.notProperty(included.step, 'hand_record')
  })

  test('a batch archived since takes an answer, and takes it back', async (t) => {
    const { accepted, read, say } = await unmadeChange(t)
    await accepted({ kind: 'batch', archived: true })
    assert.strictEqual(await say('done'), 200)
    assert.isNull(roundNeed(await read()))
    assert.strictEqual(await say(null), 200)
    assert.strictEqual(roundNeed(await read()), 'not_made')
  })

  test('a round that couldn’t make a new record stops asking once each step is answered', async (t) => {
    const batch = await releasedBatch(t)
    const { accepted, apply, approved, companyPart, fixture, prepared } = batch
    await accepted({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id: ACME, kind: 'manufacturer', value: { name: 'Acme' } }],
    })
    const acme = { draft_id: ACME, kind: 'manufacturer' as const }
    await accepted(companyPart('manufacturer', { company: acme, number: 'MPN-1' }))
    const runId = await approved(await prepared())
    // Someone adds the company first, so InvenTree refuses the round's own.
    await fixture.fake.seedCatalogue({
      companies: [{ pk: 5003, name: 'Acme', is_manufacturer: true, is_supplier: false }],
    })
    await apply(runId)
    const read = async () => (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const offered = (await read()).supported_effects!.filter((step) => step.hand_answers)
    assert.deepEqual(
      offered.map(({ kind, hand_answers: answers }) => [kind, answers]),
      [
        ['create_manufacturer', ['nothing_to_do']],
        ['add_manufacturer_part', ['done', 'nothing_to_do']],
      ],
    )

    for (const { operation_key: key } of offered) {
      const run = await read()
      assert.strictEqual(roundNeed(run), 'not_made')
      const { status } = await fixture.http(`/runs/${runId}/hand-record`, {
        expected_run_revision: run.revision,
        effect_key: key,
        answer: 'nothing_to_do',
      })
      assert.strictEqual(status, 200)
    }

    assert.isNull(roundNeed(await read()))
  })

  test('a new record takes no answer while half of a split lot can still go in', async (t) => {
    const batch = await releasedBatch(t)
    const { a, b, accepted, apply, approved, companyPart, fixture, prepared, price } = batch
    await accepted({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id: ACME, kind: 'manufacturer', value: { name: 'Acme' } }],
    })
    const acme = { draft_id: ACME, kind: 'manufacturer' as const }
    for (const lot of [a, b]) {
      const choice = { company: acme, number: 'MPN-1' }
      await accepted(companyPart('manufacturer', choice, { lot_id: lot }))
      await price(REFUSED_PRICE, lot)
    }
    const runId = await approved(await prepared([a, b]))
    await fixture.fake.seedCatalogue({
      companies: [{ pk: 5003, name: 'Acme', is_manufacturer: true, is_supplier: false }],
    })
    await apply(runId)
    await splitLot(batch, b)
    await accepted({ kind: 'lot_exclusion', lot_id: a, reason: 'Counted twice' })

    const run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const maker = run.supported_effects!.find(({ kind }) => kind === 'create_manufacturer')!
    assert.deepEqual(maker.wanted_by, [a])
    assert.notProperty(maker, 'hand_answers')
    assert.strictEqual(roundNeed(run), 'not_made')
  })

  test('the same value chosen again asks again, whatever was said of the last choice', async (t) => {
    const { accepted, change, read, say, valueChange } = await unmadeChange(t)
    assert.strictEqual(await say('done'), 200)
    // Cleared, nobody is needed, and what was said still shows.
    const now = { ...tolerance, data: '2%' }
    await accepted(valueChange(now, null, { base: '1%' }))
    assert.strictEqual((await change()).hand_record!.answer, 'done')

    await accepted(valueChange(now, '1%'))

    assert.strictEqual(roundNeed(await read()), 'not_made')
    assert.deepEqual((await change()).hand_answers, ['done', 'nothing_to_do'])
    assert.strictEqual(await say('nothing_to_do'), 200)
    assert.isNull(roundNeed(await read()))
  })
})
