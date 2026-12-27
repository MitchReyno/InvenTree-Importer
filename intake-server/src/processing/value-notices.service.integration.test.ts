import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import type { FieldQuestionsDto } from '@invimport/contracts'
import { RESPONSE_GUIDANCE } from '@invimport/contracts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { transaction } from '#/db/database.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { notifyRevisionOnce } from '#/processing/currentness.service.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import { recordsReader } from '#/records/reader.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { checkedSelection } from '#/review/selection.service.ts'
import {
  catalogue,
  facts,
  estimate,
  ledLot,
  observeMaker,
  type Batch,
} from '#test/support/field-figures.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { edit, inputOf, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import {
  overrideItems,
  publishFacts,
  publishIdentity,
  toldValues,
} from '#test/support/value-notices.ts'

useSystemClock()

const COUNTED = {
  quantity: '500',
  packaging: { kind: 'bag', seal: 'opened' },
  date_code: '2318',
  condition: 'new',
}

/** A batch whose lead counted its LED lot. */
async function counted(t: TestContext, values: Record<string, unknown> = COUNTED) {
  const batch = await formedBatch(t, { stageInputs: true })
  const led = await ledLot(batch)
  const proposalId = await publishFacts(batch, led, values)
  const lotId = led.lot.id
  const set = (quantity: object) =>
    edit(batch.fixture, batch.batchId, { kind: 'lot', id: lotId, quantity })
  const setStock = async (stock: Record<string, unknown>) => {
    const held = (await snapshotOf(batch.fixture, batch.batchId)).stock?.lots.find(
      (item) => item.lot_id === lotId,
    ) as Record<string, unknown> | undefined
    const base = Object.fromEntries(
      Object.keys(stock).map((field) => [field, held?.[field] ?? { mode: 'inherit' }]),
    )
    return edit(batch.fixture, batch.batchId, { kind: 'lot', id: lotId, stock: { ...stock, base } })
  }
  return {
    batch,
    led,
    lotId,
    proposalId,
    set,
    setStock,
    told: () => toldValues(batch, batch.leadJob),
  }
}

async function startPart(batch: Batch, lotIds: string[], mpn: string) {
  const refs = await catalogue(batch)
  return edit(batch.fixture, batch.batchId, {
    kind: 'start_part',
    label: 'Red LED',
    lot_ids: lotIds,
    spec: {
      name: 'Red LED',
      category: refs.category,
      parameters: [],
      manufacturer: { company: refs.company, mpn },
      supplier: null,
      tags: [],
    },
  })
}

describe('value notices for the facts Examine gave', () => {
  test('a quantity edit tells the lead both values, whose stands and how to respond', async (t) => {
    const { batch, lotId, proposalId, set } = await counted(t)
    const applied = await set({ mode: 'set', value: '480' })
    const items = await overrideItems(batch, batch.leadJob)
    assert.lengthOf(items, 1)
    const [{ item, overrides, key }] = items
    assert.deepInclude(overrides[0], {
      lot_id: lotId,
      field: 'quantity',
      proposal_id: proposalId,
      agent_value: '500',
      operator_value: '480',
      via: 'edit',
    })
    assert.deepEqual(item.fields, ['quantity'])
    assert.deepInclude(item.source, { kind: 'operator' })
    assert.strictEqual(item.brief_revision, applied.revision)
    assert.match(item.reason, /^The operator set this lot's quantity to 480; you gave 500\./)
    assert.isTrue(item.reason.endsWith(RESPONSE_GUIDANCE))
    assert.match(key, new RegExp(`^override:[0-9a-f-]{36}:\\d+:${batch.leadJob}$`))
  })

  test('each stock field, a cleared one included, is told in one item', async (t) => {
    const { setStock, told } = await counted(t)
    await setStock({
      packaging: { mode: 'set', value: { kind: 'reel', seal: 'sealed' } },
      batch: { mode: 'clear' },
      condition: { mode: 'set', value: 'damaged' },
    })
    assert.deepEqual(await told(), [
      [
        'condition: new -> Damaged (edit)',
        'date_code: 2318 -> cleared (edit)',
        'packaging: bag, opened -> reel, sealed (edit)',
      ],
    ])
  })

  test('keeping the agent’s value, or leaving the quantity unselected, tells nobody', async (t) => {
    const { set, setStock, told } = await counted(t)
    await set({ mode: 'set', value: '500' })
    await set({ mode: 'unset' })
    await setStock({ batch: { mode: 'set', value: '2318' } })
    assert.deepEqual(await told(), [])
    // The control: Capture's own "Explicitly clear" is the operator's value.
    await set({ mode: 'clear' })
    assert.deepEqual(await told(), [['quantity: 500 -> cleared (edit)']])
  })

  test('a pair is told once: not for a republish or a change back, but for a new value', async (t) => {
    const { batch, led, set, told } = await counted(t)
    await set({ mode: 'set', value: '480' })
    await publishFacts(batch, led, COUNTED)
    await set({ mode: 'set', value: '500' })
    await set({ mode: 'set', value: '480' })
    assert.deepEqual(await told(), [['quantity: 500 -> 480 (edit)']])
    await publishFacts(batch, led, { ...COUNTED, quantity: '470' })
    assert.deepEqual((await told()).slice(1), [['quantity: 470 -> 480 (edit)']])
  })

  test('a Review bulk edit tells the lead in one item, and its preview tells nobody', async (t) => {
    const { batch, lotId, told } = await counted(t)
    const other = await batch.lot('16 mhz crystal')
    const review = operatorReviewService(batch.fixture.db.pool, batch.fixture.config)
    const send = async (preview: boolean) =>
      review.bulkEdit(batch.batchId, randomUUID(), {
        expected_revision: (await snapshotOf(batch.fixture, batch.batchId)).revision,
        preview,
        lot_ids: [lotId, other.id],
        change: { quantity: { mode: 'set', value: '480' } },
      })
    await send(true)
    assert.deepEqual(await told(), [])
    await send(false)
    const [changes, ...more] = await told()
    assert.include(changes, 'quantity: 500 -> 480 (edit)')
    assert.lengthOf(more, 0)
  })

  test('a batch default the lot inherits overrides its packaging', async (t) => {
    const { batch, told } = await counted(t)
    await edit(batch.fixture, batch.batchId, {
      kind: 'defaults',
      quantity: { mode: 'unset' },
      location: { mode: 'unset' },
      stock: {
        packaging: { mode: 'set', value: { kind: 'tube' } },
        base: { packaging: { mode: 'unset' } },
      },
    })
    assert.deepEqual(await told(), [['packaging: bag, opened -> tube (edit)']])
  })

  test('a field question’s answer is told as an answer', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const led = await ledLot(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const published = await result(
      tools(batch).propose(lead, facts(led, estimate(led, '50', 'low', ['100']))),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const read = (await batch.fixture.http(`/batches/${batch.batchId}/field-questions`))
      .value as FieldQuestionsDto
    const question = read.questions.find((item) => item.lot_id === led.lot.id)!
    const answered = await batch.fixture.http(`/batches/${batch.batchId}/field-answers`, {
      lot_id: led.lot.id,
      field: 'quantity',
      basis: question.basis,
      expected_capture_revision: (await snapshotOf(batch.fixture, batch.batchId)).revision,
      answer: { kind: 'choice', option_id: '1' },
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual(await toldValues(batch, batch.leadJob), [['quantity: 50 -> 100 (answer)']])
  })

  test('the answer to the lead’s own question tells it the value it gave was replaced', async (t) => {
    const { batch, lotId, told } = await counted(t)
    const { fixture, batchId } = batch
    const lead = await running(fixture, batch.leadAttempt)
    const asked = await result(tools(batch).ask(lead, syntheticQuestion(lotId)))
    assert.strictEqual(asked.ok, true, JSON.stringify(asked))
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
    assert.deepEqual(await told(), [['quantity: 500 -> 480 (answer)']])
  })

  test('a same-item mark that moves the operator’s count tells the lead in that write', async (t) => {
    const { batch, lotId, led } = await counted(t)
    const { fixture, batchId } = batch
    const crystal = await batch.lot('16 mhz crystal')
    await edit(fixture, batchId, {
      kind: 'observation_move',
      observation_id: crystal.evidence_observation_ids![0],
      lot_id: lotId,
    })
    const [first, second] = [led.lot, crystal].map((lot) => lot.evidence_observation_ids![0])
    for (const id of [first, second]) {
      const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
        (item) => item.id === id,
      )!
      await edit(fixture, batchId, {
        kind: 'observation',
        observation_id: id,
        evidence_version_id: observation.evidence_version_id,
        page: observation.page,
        region: observation.region,
        visible_count: 5,
      })
    }
    await publishFacts(batch, await ledLot(batch), { quantity: '10' })
    await edit(fixture, batchId, {
      kind: 'lot',
      id: lotId,
      quantity: { mode: 'set', value: '10' },
    })
    const mark = (same: string | null) =>
      edit(fixture, batchId, {
        kind: 'observation_same_item',
        observation_id: second,
        same_as: same,
      })
    const before = (await toldValues(batch, batch.leadJob)).length
    await mark(first)
    assert.deepEqual((await toldValues(batch, batch.leadJob)).slice(before), [
      ['quantity: 10 -> 5 (edit)'],
    ])
  })

  test('facts an observation’s count made stale still say what the lead gave', async (t) => {
    const { batch, led, set, told } = await counted(t)
    const snapshot = await snapshotOf(batch.fixture, batch.batchId)
    const observation = snapshot.evidence_observations!.find(
      (item) => item.id === led.lot.evidence_observation_ids![0],
    )!
    await edit(batch.fixture, batch.batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      visible_count: (observation.visible_count ?? 0) + 1,
    })
    await set({ mode: 'set', value: '480' })
    assert.deepEqual(await told(), [['quantity: 500 -> 480 (edit)']])
  })

  test('a cancelled lead is told nothing, and what still stands once it works again', async (t) => {
    const { batch, set, told } = await counted(t)
    await batch.fixture.db.pool.query(
      "UPDATE processing_attempt SET state='cancelled' WHERE id=$1",
      [batch.leadAttempt],
    )
    await set({ mode: 'set', value: '480' })
    assert.deepEqual(await told(), [])
    await batch.fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
      batch.leadAttempt,
    ])
    await set({ mode: 'set', value: '480' })
    assert.deepEqual(await told(), [['quantity: 500 -> 480 (edit)']])
  })
})

describe('value notices at the other writers', () => {
  test('two writers in one transaction tell their own pairs under their own keys', async (t) => {
    const { batch, lotId, set } = await counted(t)
    const { fixture, batchId } = batch
    await batch.fixture.db.pool.query(
      "UPDATE processing_attempt SET state='cancelled' WHERE id=$1",
      [batch.leadAttempt],
    )
    await set({ mode: 'set', value: '480' })
    const first = await snapshotOf(fixture, batchId)
    await set({ mode: 'set', value: '470' })
    const second = await snapshotOf(fixture, batchId)
    await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
      batch.leadAttempt,
    ])
    await transaction(fixture.api.pool, async (client) => {
      for (const capture of [first, second, second]) {
        await valueNotices(client, fixture.config, { capture, lotIds: [lotId] })
      }
    })
    const items = await overrideItems(batch, batch.leadJob)
    assert.deepEqual(
      items.map(({ overrides }) => overrides.map((change) => change.operator_value)),
      [['480'], ['470']],
    )
    const [one, two] = items.map(({ key }) => key.split(':'))
    assert.strictEqual(one[1], two[1])
    assert.notStrictEqual(one[2], two[2])
  })

  test('an item too long for one is split, and its key sends it only once', async (t) => {
    const { batch, lotId, proposalId } = await counted(t)
    const key = `override:${randomUUID()}:1:${batch.leadJob}`
    const changes = Array.from({ length: 60 }, (_, index) => ({
      kind: 'override' as const,
      lot_id: lotId,
      field: 'date_code' as const,
      proposal_id: proposalId,
      agent_value: 'a'.repeat(500),
      operator_value: 'b'.repeat(500),
      via: 'edit' as const,
      pair: index.toString(16).padStart(64, '0'),
    }))
    const send = () =>
      transaction(batch.fixture.api.pool, (client) =>
        notifyRevisionOnce(
          client,
          batch.leadJob,
          key,
          { fields: ['quantity'], reason: 'Many values changed.', changes },
          { origin: { by: 'operator' }, briefRevision: '1' },
        ),
      )
    await send()
    const parts = await overrideItems(batch, batch.leadJob)
    assert.isAbove(parts.length, 1)
    assert.strictEqual(parts[0].key, `${key}:part1`)
    // Every value is in the parts, so none points the session at its brief.
    assert.isTrue(parts.every(({ item }) => item.values_in_brief === undefined))
    assert.lengthOf(
      parts.flatMap(({ overrides }) => overrides),
      60,
    )
    await send()
    assert.lengthOf(await overrideItems(batch, batch.leadJob), parts.length)
  })

  test('preparation tells the lead an override its writer couldn’t, and once', async (t) => {
    const { batch, lotId, set, told } = await counted(t)
    const { fixture, batchId } = batch
    const lead = (state: string) =>
      fixture.db.pool.query('UPDATE processing_attempt SET state=$2 WHERE id=$1', [
        batch.leadAttempt,
        state,
      ])
    await lead('cancelled')
    await set({ mode: 'set', value: '480' })
    await lead('running')
    assert.deepEqual(await told(), [])
    const { revision } = await snapshotOf(fixture, batchId)
    const config = { ...fixture.config, origin: '', credentialRef: '' } as ManualConfig
    const check = () =>
      transaction(fixture.db.pool, (client) =>
        checkedSelection(client, config, batchId, {
          expected_batch_revision: revision,
          selected_lot_ids: [lotId],
        }),
      )
    await check()
    await check()
    assert.deepEqual(await told(), [['quantity: 500 -> 480 (edit)']])
  })

  test('confirming the agent’s value from its record tells nobody', async (t) => {
    const { batch, lotId, told } = await counted(t)
    const { fixture, batchId } = batch
    const { records } = await recordsReader(
      fixture.api.pool,
      fixture.config,
      fixture.config,
      false,
    ).withProcessing(batchId)
    const record = records.records.find((item) => item.key === `stock_item:${lotId}`)!
    const values = record.proposed_values?.filter((item) => item.confirm) ?? []
    assert.isAbove(values.length, 0)
    for (const { confirm } of values) {
      await edit(fixture, batchId, confirm!)
    }
    assert.deepEqual(await told(), [])
  })

  test('merged lots that disagree leave a detail undecided, which nobody sent', async (t) => {
    const { batch, lotId, setStock } = await counted(t)
    const { fixture, batchId } = batch
    await setStock({ packaging: { mode: 'set', value: { kind: 'reel', seal: 'sealed' } } })
    const crystal = await batch.lot('16 mhz crystal')
    await operatorReviewService(fixture.db.pool, fixture.config).restructure(
      batchId,
      randomUUID(),
      {
        expected_revision: (await snapshotOf(fixture, batchId)).revision,
        preview: false,
        change: {
          kind: 'merge_lots',
          lot_ids: [lotId, crystal.id],
          label: 'Merged',
          quantity: '960',
          part_subject_id: null,
          confirm_same_physical_contribution: true,
        },
      },
    )
    const merged = await ledLot(batch, 'Merged')
    const held = (await snapshotOf(fixture, batchId)).stock!.lots
    assert.deepEqual(held.find((item) => item.lot_id === merged.lot.id)?.packaging, {
      mode: 'unknown',
    })
    const before = await toldValues(batch, batch.leadJob)
    await publishFacts(batch, merged, COUNTED)
    // The control: the quantity they did send is told.
    assert.deepEqual((await toldValues(batch, batch.leadJob)).slice(before.length), [
      ['quantity: 500 -> 960 (edit)'],
    ])
  })

  test('a retired lot and an archived batch tell nobody', async (t) => {
    const { batch, lotId, set, told } = await counted(t)
    const { fixture, batchId } = batch
    await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
      batch.leadAttempt,
    ])
    await set({ mode: 'set', value: '480' })
    await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
      batch.leadAttempt,
    ])
    const capture = await snapshotOf(fixture, batchId)
    const judge = (read: typeof capture) =>
      transaction(fixture.api.pool, (client) =>
        valueNotices(client, fixture.config, { capture: read, lotIds: [lotId] }),
      )
    await judge({ ...capture, archived: true })
    await judge({
      ...capture,
      lots: capture.lots.map((lot) => (lot.id === lotId ? { ...lot, retired: true } : lot)),
    })
    assert.deepEqual(await told(), [])
    // The control: the same capture, live.
    await judge(capture)
    assert.lengthOf(await told(), 1)
  })
})

describe('value notices for the identity Examine gave', () => {
  test('an MPN the lead gives a lot the operator already identified is not placed, so not told', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const led = await ledLot(batch)
    await startPart(batch, [led.lot.id], 'LTST-C191KRKT')
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])
    const lead = await running(batch.fixture, batch.leadAttempt)
    await result(tools(batch).read_batch(lead, {}))
    const other = { mpn: 'LTST-C190KRKT', manufacturer: 'Lite-On' }
    await publishIdentity(batch, await ledLot(batch), other)
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])
  })

  test('the lead moving a lot to a Part the operator identified is told what it replaced', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const crystal = await batch.lot('16 mhz crystal')
    await startPart(batch, [crystal.id], 'LTST-C191KRKT')
    const before = await snapshotOf(fixture, batchId)
    const part = before.lots.find((lot) => lot.id === crystal.id)!.part_subject_id!
    const lead = await running(fixture, batch.leadAttempt)
    await result(tools(batch).read_batch(lead, {}))
    await publishIdentity(batch, await ledLot(batch), {
      mpn: 'LTST-C190KRKT',
      manufacturer: 'Lite-On',
    })
    const told = (await toldValues(batch, batch.leadJob)).length
    // Publishing took a capability of its own, which replaced this one.
    const again = await running(fixture, batch.leadAttempt)
    const relinked = await result(
      tools(batch).propose_lot(again, {
        base_revision: (await snapshotOf(fixture, batchId)).revision,
        lot_id: led.lot.id,
        observation_ids: led.lot.evidence_observation_ids!,
        part: { part_subject_id: part },
      }),
    )
    assert.strictEqual(relinked.ok, true, JSON.stringify(relinked))
    const linked = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === led.lot.id)
    assert.strictEqual(linked?.part_subject_id, part)
    assert.deepEqual((await toldValues(batch, batch.leadJob)).slice(told), [
      ['mpn: LTST-C190KRKT -> LTST-C191KRKT (edit)'],
    ])
  })

  test('confirming another MPN tells the lead, though the edit stales its identity', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: 'LTST-C190KRKT', manufacturer: 'Vishay' })
    await startPart(batch, [led.lot.id], 'LTST-C191KRKT')
    assert.deepEqual(await toldValues(batch, batch.leadJob), [
      ['manufacturer: Vishay -> Lite-On (edit)', 'mpn: LTST-C190KRKT -> LTST-C191KRKT (edit)'],
    ])
  })

  test('lots on one Part: only the lot the lead identified is told of', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const led = await ledLot(batch)
    const crystal = await batch.lot('16 mhz crystal')
    await publishIdentity(batch, led, { mpn: 'LTST-C190KRKT', manufacturer: 'Vishay' })
    await startPart(batch, [led.lot.id, crystal.id], 'LTST-C191KRKT')
    const [item, ...more] = await overrideItems(batch, batch.leadJob)
    assert.deepEqual(more, [])
    assert.sameMembers(
      item.overrides.map((change) => `${change.lot_id} ${change.field}`),
      [`${led.lot.id} mpn`, `${led.lot.id} manufacturer`],
    )
  })

  test('a maker already observed under a longer name isn’t told in its place', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const led = await ledLot(batch)
    await observeMaker(batch, randomUUID(), '63', 'Vishay Dale')
    await publishIdentity(batch, led, { mpn: 'LTST-C191KRKT', manufacturer: 'Vishay' })
    await startPart(batch, [led.lot.id], 'LTST-C191KRKT')
    assert.deepEqual(await toldValues(batch, batch.leadJob), [
      ['manufacturer: Vishay -> Lite-On (edit)'],
    ])
  })

  test('another spelling of the lead’s part number replaces nothing', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: 'ltst-c191 krkt', manufacturer: 'Lite-On Inc' })
    await startPart(batch, [led.lot.id], 'LTST-C191KRKT')
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])
  })

  test('confirming the identity Examine gave tells nobody', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' })
    await startPart(batch, [led.lot.id], 'LTST-C191KRKT')
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])
  })
})
