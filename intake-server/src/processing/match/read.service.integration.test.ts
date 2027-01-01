import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import type { BatchMatchDto, CaptureSnapshotDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { transaction } from '#/db/database.ts'

import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import { decidedPartOf } from './read.service.ts'
import { RES_0144, matchFixture, operatorLots, answer } from '#test/support/match-lots.ts'
import { matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'
import { ledLot } from '#test/support/lead-facts.ts'

useSystemClock()

const LED_MPN = 'LTST-C191KRKT'

describe('reading a batch’s Match', () => {
  test('a lot Review retired leaves the Match read, its question superseded', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    await fixture.db.pool.query(
      'INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id) VALUES ($1,$2,$3,$4)',
      [capture.batch.id, a.id, capture.batch.revision, fixture.config.actorId],
    )
    const match = await matchOf(fixture, capture.batch.id)
    assert.deepEqual(
      match.lots.map((lot) => lot.lot_id),
      [b.id],
    )
    const retired = match.questions.find((question) => question.lot_id === a.id)!
    assert.strictEqual(retired.state, 'superseded')
    const refused = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${retired.id}/answers`,
      answer(retired, 'new_part'),
    )
    assert.strictEqual((refused.value as { code: string }).code, 'stale_question')
  })

  test('a lot relinked before its drift search settles offers no old target or location, and confirming it is refused', async (t) => {
    const { fixture, reader } = await matchFixture(t, {
      ...RES_0144,
      stock: [{ pk: 7201, part: 144, quantity: '20', location: 44 }],
    })
    const { capture, part, a, b } = await operatorLots(fixture, MPN)
    const batchId = capture.batch.id
    await settleMatch(fixture, reader)
    for (const lot of [a, b]) {
      const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
      const answered = await fixture.http(
        `/batches/${batchId}/match/questions/${question.id}/answers`,
        answer(question, 'add_stock_1'),
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    }
    const context = fixture.config.targetContextId
    const drawer = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label)
     VALUES($1,$2,$3,$4,'location','44','Drawer 4')`,
      [drawer, batchId, fixture.config.targetId, context],
    )
    const records = recordsReader(
      fixture.api.pool,
      {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: context,
      },
      fixture.config,
      false,
    )
    const proposedFor = async () =>
      (await records(batchId)).records
        .find((record) => record.key === 'location:proposed:44')
        ?.location_proposal?.reasons.map((reason) => [reason.lot_id, reason.part_pk])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0])))
    assert.deepEqual(
      await proposedFor(),
      [
        [a.id, '144'],
        [b.id, '144'],
      ].sort((x, y) => x[0].localeCompare(y[0])),
    )

    // The operator moves A back to the shared draft before the drift search settles.
    const edit = async (change: unknown) => {
      const current = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      return fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change,
      })
    }
    const moved = await edit({ kind: 'lot', id: a.id, part_subject_id: part.id })
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    const drifted = (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === a.id)!
    assert.strictEqual(drifted.state, 'searching')
    assert.strictEqual(drifted.target, undefined)
    assert.strictEqual(drifted.outcome, undefined)
    assert.deepEqual(drifted.candidates, [])
    assert.deepEqual(await proposedFor(), [[b.id, '144']])

    // An already open panel's confirmation of the overtaken proposal is refused; B's still saves.
    const confirm = (lotId: string) =>
      edit({
        kind: 'confirm_location',
        lot_id: lotId,
        part_pk: '144',
        location: {
          observation_id: drawer,
          target_context_id: context,
          model: 'location',
          pk: '44',
        },
      })
    const stale = await confirm(a.id)
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.strictEqual((stale.value as { code: string }).code, 'location_proposal_stale')
    const saved = await confirm(b.id)
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.value))
    const lotB = (saved.value as CaptureSnapshotDto).lots.find((lot) => lot.id === b.id)!
    assert.deepEqual(lotB.location, {
      mode: 'set',
      value: { observation_id: drawer, target_context_id: context, model: 'location', pk: '44' },
    })
    // A location nothing proposes for the lot is refused too.
    const elsewhere = await edit({
      kind: 'confirm_location',
      lot_id: b.id,
      part_pk: '144',
      location: { observation_id: drawer, target_context_id: context, model: 'location', pk: '45' },
    })
    assert.strictEqual(elsewhere.status, 409, JSON.stringify(elsewhere.value))
  })

  test('a decided lot’s Part has the LED_MPN and maker its latest search listed', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    await fake.seedMatch({ parts: [{ pk: 415, name: LED_MPN }] })
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: LED_MPN, manufacturer: 'Lite-On' })
    await settleMatch(fixture, reader)
    const decided = () =>
      transaction(fixture.api.pool, (client) => decidedPartOf(client, led.lot.id))
    assert.isUndefined(await decided())

    const { questions } = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const question = questions.find((item) => item.lot_id === led.lot.id && item.state === 'open')!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'fill_gaps_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const linked = { decision: 'fill_gaps', targetPartPk: '415' } as const
    assert.deepEqual(await decided(), {
      ...linked,
      identity: { part_pk: '415', makers: [], complete: true },
    })

    const maker = {
      pk: 61,
      part: 415,
      mpn: LED_MPN,
      manufacturer: 61,
      manufacturer_name: 'Lite-On',
    }
    await fake.seedMatch({ parts: [], manufacturerParts: [maker] })
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [led.lot.id] })
    await settleMatch(fixture, reader)
    assert.deepEqual(await decided(), {
      ...linked,
      identity: {
        part_pk: '415',
        makers: [{ mpn: LED_MPN, manufacturer: { pk: '61', name: 'Lite-On' } }],
        complete: true,
      },
    })
  })
})
