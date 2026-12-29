import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import {
  RESPONSE_GUIDANCE,
  type BatchMatchDto,
  type RecordValue,
  type ReliedField,
} from '@invimport/contracts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { transaction } from '#/db/database.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { checkedSelection } from '#/review/selection.service.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { formedBatch, settleClear, settleMatch, type Batch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { researcher, staleReason, toldNow, valueItems } from '#test/support/relied-values.ts'
import { result, revisions, tools } from '#test/support/stage-outputs.ts'
import { requeueLot, running, inputOf } from '#test/support/stage-sessions.ts'
import { publishFacts, publishIdentity, toldValues } from '#test/support/value-notices.ts'
import { selectProposalCurrentnessFacts } from './attempts/attempts.repository.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'
import { ledLot } from '#test/support/lead-facts.ts'

useSystemClock()

const BAG = { kind: 'bag', seal: 'opened' }
const FACTS = { quantity: '500', packaging: BAG }

/** A lot the lead counted, with a Research session that names the values it used. */
async function relying(t: TestContext) {
  const batch = await formedBatch(t)
  await publishFacts(batch, await ledLot(batch), FACTS)
  return reliedOn(batch)
}

async function reliedOn(batch: Batch) {
  const { fixture, batchId } = batch
  const led = await ledLot(batch)
  const research = await researcher(batch)
  const lotId = led.lot.id

  /** Publishes an output that used one value. */
  const using = (field: ReliedField, value: RecordValue | null) =>
    research.publish([research.relied(field, value)])
  const set = (value: string) =>
    edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value } })
  const setPackaging = (value: object) =>
    edit(fixture, batchId, {
      kind: 'lot',
      id: lotId,
      stock: { packaging: { mode: 'set', value }, base: { packaging: { mode: 'inherit' } } },
    })
  return {
    batch,
    led,
    lotId,
    research,
    using,
    set,
    setPackaging,
    items: () => valueItems(batch, research.jobId),
    stale: (id: string) => staleReason(batch, id),
  }
}

async function countOf(batch: Batch, observationId: string, visible_count: number) {
  const { fixture, batchId } = batch
  const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
    (item) => item.id === observationId,
  )!
  await edit(fixture, batchId, {
    kind: 'observation',
    observation_id: observation.id,
    evidence_version_id: observation.evidence_version_id,
    page: observation.page,
    region: observation.region,
    visible_count,
  })
}

/** Moves the crystal's observation into the lot, so it has two of five items each. */
async function twoObservations(batch: Batch) {
  const crystal = await batch.lot('16 mhz crystal')
  const led = await batch.lot('led 0603 red')
  const [first, second] = [led, crystal].map((lot) => lot.evidence_observation_ids![0])
  await edit(batch.fixture, batch.batchId, {
    kind: 'observation_move',
    observation_id: second,
    lot_id: led.id,
  })
  await countOf(batch, first, 5)
  await countOf(batch, second, 5)
  // The move releases the lot, so its Research starts again from a new identity.
  await publishIdentity(batch, await ledLot(batch), { mpn: 'LTST-C190KRKT' })
  await settleClear(batch.fixture)
  const mark = (same: string | null) =>
    edit(batch.fixture, batch.batchId, {
      kind: 'observation_same_item',
      observation_id: second,
      same_as: same,
    })
  return { first, mark }
}

/** The same lot with two of its items seen, five of each, and the lead's count of them. */
async function recounted(t: TestContext) {
  const batch = await formedBatch(t)
  const { first, mark } = await twoObservations(batch)
  await publishFacts(batch, await ledLot(batch), { ...FACTS, quantity: '10' })
  return { first, mark, ...(await reliedOn(batch)) }
}

describe('a value that changes', () => {
  test('stales the outputs that named it, and tells their session once', async (t) => {
    const { batch, lotId, research, using, setPackaging, items, stale } = await relying(t)
    const packed = await using('packaging', BAG)
    const counted = await using('quantity', '500')
    const applied = await setPackaging({ kind: 'reel', seal: 'sealed' })
    assert.strictEqual(await stale(packed), 'operator_correction')
    assert.isNull(await stale(counted))
    const [told, ...more] = await items()
    assert.lengthOf(more, 0)
    assert.deepEqual(told.values, [
      {
        kind: 'value',
        lot_id: lotId,
        field: 'packaging',
        to: 'reel, sealed',
        ref: research.relied('packaging', { kind: 'reel', seal: 'sealed' }).ref,
      },
    ])
    assert.deepEqual(told.stale, [packed])
    assert.deepEqual(told.item.fields, ['quantity'])
    assert.deepInclude(told.item.source, { kind: 'operator' })
    assert.strictEqual(told.item.brief_revision, applied.revision)
    assert.match(told.item.reason, /^This lot's packaging is now reel, sealed, so your outputs/)
    assert.isTrue(told.item.reason.endsWith(RESPONSE_GUIDANCE))
    assert.match(told.key, new RegExp(`^value:[0-9a-f-]{36}:\\d+:${research.jobId}$`))
    // The lot stays with the session: nothing released or replaced its work.
    const jobs = await batch.successors(lotId)
    assert.strictEqual(jobs.find((row) => row.stage === 'research')?.attempt_id, research.attemptId)
  })

  test('from Examine stales with Examine as its source, unless the operator’s stands', async (t) => {
    const { batch, led, research, using, set, items, stale } = await relying(t)
    const output = await using('quantity', '500')
    await publishFacts(batch, led, { ...FACTS, quantity: '490' })
    assert.strictEqual(await stale(output), 'source_superseded')
    const [told] = await items()
    assert.deepEqual(toldNow(told), ['quantity: 490'])
    assert.deepInclude(told.item.source, { kind: 'session', stage: 'examine' })

    await set('480')
    const kept = await using('quantity', '480')
    await publishFacts(batch, led, { ...FACTS, quantity: '470' })
    assert.isNull(await stale(kept))
    assert.lengthOf(await valueItems(batch, research.jobId), 1)
  })

  test('is not one the operator confirmed, or Examine gave again', async (t) => {
    const { batch, led, using, set, items, stale } = await relying(t)
    const output = await using('quantity', '500')
    await publishFacts(batch, led, FACTS)
    await set('500')
    assert.isNull(await stale(output))
    assert.lengthOf(await items(), 0)
    // The control: another value.
    await set('480')
    assert.strictEqual(await stale(output), 'operator_correction')
    assert.deepEqual((await items()).map(toldNow), [['quantity: 480']])
  })

  test('by an answer stales the asker’s output, and it gets the answer alone', async (t) => {
    const { batch, lotId, research, using, items, stale } = await relying(t)
    const { fixture, batchId } = batch
    const output = await using('quantity', '500')
    const asked = await result(
      tools(batch).ask(await running(fixture, research.attemptId), syntheticQuestion(lotId)),
    )
    assert.isTrue(asked.ok, JSON.stringify(asked))
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: research.attemptId,
      input_sha256: (await inputOf(fixture, research.attemptId)).digest,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await stale(output), 'answer_received')
    assert.lengthOf(await items(), 0)
    assert.lengthOf(await revisions(fixture, research.jobId), 0)
  })

  test('by the lead’s question answered reaches Research as an answer', async (t) => {
    const { batch, lotId, using, items, stale } = await relying(t)
    const { fixture, batchId } = batch
    const output = await using('quantity', '500')
    const asked = await result(
      tools(batch).ask(await running(fixture, batch.leadAttempt), syntheticQuestion(lotId)),
    )
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: batch.leadAttempt,
      input_sha256: (await inputOf(fixture, batch.leadAttempt)).digest,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await stale(output), 'answer_received')
    assert.deepEqual((await items()).map(toldNow), [['quantity: 480']])
  })

  test('is provisional while a question about the count an output named is open', async (t) => {
    const { batch, lotId, research } = await relying(t)
    const { fixture, batchId } = batch
    // Named only by value: it says nothing of the quantity in its fields.
    const counted = await research.publish([research.relied('quantity', '500')], ['identity'])
    const packed = await research.publish([research.relied('packaging', BAG)], ['identity'])
    const asked = await result(
      tools(batch).ask(await running(fixture, batch.leadAttempt), syntheticQuestion(lotId)),
    )
    const facts = await transaction(fixture.db.pool, (client) =>
      selectProposalCurrentnessFacts(client, batchId, [counted, packed]),
    )
    const waiting = new Map(facts.rows.map((row) => [row.id, row.provisional_question_ids]))
    assert.deepEqual(waiting.get(counted), [String(asked.id)])
    assert.deepEqual(waiting.get(packed), [])
  })

  test('in a Review bulk edit or a batch default reaches the outputs too', async (t) => {
    const { batch, lotId, research, using, items, stale } = await relying(t)
    const { fixture, batchId } = batch
    const counted = await using('quantity', '500')
    // Relying on the quantity too would stale it with the count.
    const packed = await research.publish([research.relied('packaging', BAG)], ['identity'])
    await operatorReviewService(fixture.db.pool, fixture.config).bulkEdit(batchId, randomUUID(), {
      expected_revision: (await snapshotOf(fixture, batchId)).revision,
      preview: false,
      lot_ids: [lotId],
      change: { quantity: { mode: 'set', value: '480' } },
    })
    assert.strictEqual(await stale(counted), 'operator_correction')
    assert.isNull(await stale(packed))
    await edit(fixture, batchId, {
      kind: 'defaults',
      quantity: { mode: 'unset' },
      location: { mode: 'unset' },
      stock: {
        packaging: { mode: 'set', value: { kind: 'tube' } },
        base: { packaging: { mode: 'unset' } },
      },
    })
    assert.strictEqual(await stale(packed), 'operator_correction')
    assert.deepEqual((await items()).map(toldNow), [['quantity: 480'], ['packaging: tube']])
  })

  test('two at once are told in one item', async (t) => {
    const { batch, led, using, items } = await relying(t)
    const outputs = [await using('quantity', '500'), await using('packaging', BAG)]
    await publishFacts(batch, led, { date_code: '2318' })
    const [told, ...more] = await items()
    assert.lengthOf(more, 0)
    assert.deepEqual(toldNow(told), ['packaging: null', 'quantity: null'])
    assert.sameMembers(told.stale, outputs)
  })
})

describe('the coarse quantity beside named values', () => {
  test('stales an output that names only the packaging, and skips one that names the quantity', async (t) => {
    const { research, using, set, stale } = await relying(t)
    const packed = await using('packaging', BAG)
    const both = await research.publish([
      research.relied('packaging', BAG),
      research.relied('quantity', '500'),
    ])
    const apart = await research.publish([research.relied('packaging', BAG)], ['identity'])
    // The operator keeps the agent's quantity: naming the field is a correction, but no value moves.
    await set('500')
    assert.strictEqual(await stale(packed), 'operator_correction')
    assert.isNull(await stale(both))
    assert.isNull(await stale(apart))
  })
})

describe('a recount', () => {
  test('of a lot the operator hasn’t counted tells the others once, when the facts change', async (t) => {
    const { batch, first, mark, ...lot } = await recounted(t)
    const { lotId, research, using, items, stale } = lot
    const { fixture, batchId } = batch
    const output = await using('quantity', '10')
    const before = (await revisions(fixture, research.jobId)).length

    await mark(first)
    await countOf(batch, first, 6)
    assert.isNull(await stale(output))
    assert.lengthOf(await revisions(fixture, research.jobId), before)
    const held = (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === lotId)
    assert.notStrictEqual(held?.quantity.mode, 'set')
    const entry = await research.read()
    assert.deepInclude(entry?.values[0], {
      value: '10',
      used: 'blank',
      ref: research.relied('quantity', '10').ref,
    })

    // The recount is the same: nobody hears of the gap.
    await publishFacts(batch, await ledLot(batch), { ...FACTS, quantity: '10' })
    assert.isNull(await stale(output))
    assert.lengthOf(await revisions(fixture, research.jobId), before)

    await publishFacts(batch, await ledLot(batch), { ...FACTS, quantity: '6' })
    assert.strictEqual(await stale(output), 'source_superseded')
    assert.deepEqual((await items()).slice(-1).map(toldNow), [['quantity: 6']])
    assert.lengthOf(await revisions(fixture, research.jobId), before + 1)
  })

  test('a same-item mark that moves the operator’s quantity tells each output once', async (t) => {
    const { batch, first, mark, ...lot } = await recounted(t)
    const { research, using, set, items, stale } = lot
    await set('10')
    const counted = await using('quantity', '10')
    const packed = await using('packaging', BAG)
    const before = (await items()).length
    const told = (await revisions(batch.fixture, research.jobId)).length
    await mark(first)
    assert.strictEqual(await stale(counted), 'operator_correction')
    // It relied on the quantity without naming it.
    assert.strictEqual(await stale(packed), 'operator_correction')
    assert.deepEqual((await items()).slice(before).map(toldNow), [['quantity: 5']])
    assert.lengthOf(await revisions(batch.fixture, research.jobId), told + 2)
  })
})

describe('a same-item mark, for an output that cites the observation', () => {
  /** The recounted lot, its operator's count, and an output resting on its first observation too. */
  async function citing(t: TestContext, count: string) {
    const { batch, first, mark, ...lot } = await recounted(t)
    await lot.set(count)
    const publish = async (named: boolean, cited: object[]) => {
      const { research } = lot
      const output = research.output(
        named ? [research.relied('quantity', count)] : undefined,
        named ? ['identity', 'quantity'] : ['identity'],
      )
      const { relies_on: base } = output
      const relies_on = { ...base, sources: [...base.sources, ...cited] }
      const published = await research.propose({ ...output, relies_on })
      assert.isTrue(published.ok, JSON.stringify(published))
      return String(published.id)
    }
    const { revision } = (
      await snapshotOf(batch.fixture, batch.batchId)
    ).evidence_observations!.find((item) => item.id === first)!
    const seen = { kind: 'evidence_observation', evidence_observation_id: first, revision }
    return { batch, publish, seen, mark: () => mark(first), ...lot }
  }

  test('tells it the quantity that followed the count', async (t) => {
    const { publish, seen, mark, items, stale } = await citing(t, '10')
    const both = await publish(true, [seen])
    const observed = await publish(false, [seen])
    const before = (await items()).length

    await mark()

    assert.strictEqual(await stale(both), 'operator_correction')
    assert.strictEqual(await stale(observed), 'operator_correction')
    const told = (await items()).slice(before)
    assert.deepEqual(told.map(toldNow), [['quantity: 5']])
    assert.deepEqual(told[0].stale, [both])
  })

  test('tells it too when it cites it only through another output', async (t) => {
    const { publish, seen, mark, items, stale } = await citing(t, '10')
    const observed = await publish(false, [seen])
    const built = await publish(true, [{ kind: 'proposal', proposal_id: observed }])
    const before = (await items()).length

    await mark()

    assert.strictEqual(await stale(built), 'operator_correction')
    assert.deepEqual((await items()).slice(before).map(toldNow), [['quantity: 5']])
  })

  test('stales it by the observation when the operator’s quantity is their own', async (t) => {
    const { batch, research, publish, seen, mark, items, stale } = await citing(t, '12')
    const both = await publish(true, [seen])
    const counted = await publish(true, [])
    const before = (await items()).length

    await mark()

    assert.strictEqual(await stale(both), 'operator_correction')
    assert.isNull(await stale(counted))
    assert.lengthOf(await items(), before)
    const told = (await revisions(batch.fixture, research.jobId)).at(-1)
    assert.includeDeepMembers(told!.changes!, [
      {
        kind: 'proposal',
        proposal_id: both,
        proposal_kind: 'research/1',
        state: 'stale',
        reason: 'operator_correction',
      },
    ])
  })
})

describe('the backstops', () => {
  test('preparation stales an output whose value changed with nobody told', async (t) => {
    const { batch, lotId, using, items, stale } = await relying(t)
    const { fixture, batchId } = batch
    const output = await using('quantity', '500')
    const kept = await using('packaging', BAG)
    // A write that tells nobody, as a missed writer would leave it.
    await fixture.db.pool.query(
      `INSERT INTO capture_selection(id,batch_id,subject_id,field,version,value,actor_id)
       VALUES($1,$2,$3,'quantity',1000,'{"mode":"set","value":"480"}',$4)`,
      [randomUUID(), batchId, lotId, fixture.identity.actor],
    )
    const { revision } = await snapshotOf(fixture, batchId)
    assert.isNull(await stale(output))
    const config = { ...fixture.config, origin: '', credentialRef: '' } as ManualConfig
    for (let run = 0; run < 2; run += 1) {
      await transaction(fixture.db.pool, (client) =>
        checkedSelection(client, config, batchId, {
          expected_batch_revision: revision,
          selected_lot_ids: [lotId],
        }),
      )
    }
    assert.strictEqual(await stale(output), 'source_superseded')
    assert.isNull(await stale(kept))
    const told = await items()
    assert.deepEqual(told.map(toldNow), [['quantity: 480']])
    assert.deepInclude(told[0].item.source, { kind: 'app' })
  })
})

describe('an override the stale outputs expose', () => {
  test('tells the lead its manufacturer in the write that stales Research’s choice', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    const mpn = '1N4148W-7-F'
    await fake.seedMatch({
      parts: [{ pk: 415, name: mpn, ipn: 'DIO-0415' }],
      manufacturerParts: [],
    })
    const led = await ledLot(batch)
    await publishFacts(batch, led, FACTS)
    const identityId = await publishIdentity(batch, led, { mpn, manufacturer: 'Vishay' })
    await settleMatch(fixture, reader)
    const { questions } = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const asked = questions.find((item) => item.lot_id === led.lot.id && item.state === 'open')!
    const answered = await fixture.http(`/batches/${batchId}/match/questions/${asked.id}/answers`, {
      expected_question_revision: asked.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    // No decision that gives a manufacturer lets Research choose one, so the mode is set here.
    await requeueLot(
      fixture,
      batchId,
      led.lot.id,
      'research',
      { outcome: null, mode: { stage: 'research', mode: 'full' } },
      [identityId],
    )

    const { company } = await catalogue(batch)
    const research = await researcher(batch)
    const { sources } = research.output(undefined)
    const said = { confidence: 'high', sources }
    const chosen = {
      manufacturer: {
        company: { choice: 'existing', reference: company, ...said },
        mpn,
        ...said,
      },
    }
    const output = await research.publish(
      [research.relied('quantity', '500')],
      ['identity', 'quantity'],
      chosen,
    )
    // InvenTree lists the maker only now, so the lot's operator manufacturer comes with it.
    await fake.seedMatch({
      parts: [],
      manufacturerParts: [
        { pk: 4151, part: 415, mpn, manufacturer: 7, manufacturer_name: 'Diodes Incorporated' },
      ],
    })
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [led.lot.id] })
    await settleMatch(fixture, reader)
    assert.deepEqual(await toldValues(batch, research.jobId), [
      ['manufacturer: Lite-On -> Diodes Incorporated (match)'],
    ])
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])

    await edit(fixture, batchId, {
      kind: 'lot',
      id: led.lot.id,
      quantity: { mode: 'set', value: '480' },
    })
    assert.strictEqual(await staleReason(batch, output), 'operator_correction')
    assert.deepEqual(await toldValues(batch, batch.leadJob), [
      ['manufacturer: Vishay -> Diodes Incorporated (match)', 'quantity: 500 -> 480 (edit)'],
    ])
  })
})
