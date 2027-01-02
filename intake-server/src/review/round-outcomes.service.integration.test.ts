import { edit, observe, prepared, snapshotOf } from '#test/support/batch-routes.ts'
import { settingsSave } from '@invimport/contracts/testing'
import { assert, describe, test, type TestContext } from 'vitest'
import {
  roundNeed,
  type BatchAttentionDto,
  type BatchRecordsDto,
  type InboxListDto,
  type ManualRunDto,
  type ManualWorkspaceDto,
  type OperatorReviewDto,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import { settleRun } from '#/execution/apply.service.ts'
import { loadRun } from '#/execution/authority.service.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.service.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { finishRound, loseSends } from '#test/support/losing-rounds.ts'
import { MAKER, MPN } from '#test/support/known-parts.ts'
import { mergeLots, splitLot } from '#test/support/lot-flags.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { chooseEffect, readRun, startRun } from '#test/support/manual-dispatch.ts'
import { applyDispatched, sendFiles } from '#test/support/record-files-pass.ts'
import type { manualFixture } from '#test/support/manual.ts'
import { approveOf, importRounds, REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import {
  confirmImages,
  crops,
  linkOriginal,
  seedCrop,
  seedOriginal,
  seedPages,
} from '#test/support/stage-images.ts'
import {
  answer,
  draftLots,
  selectDatasheet,
  settle,
  stageFixture,
} from '#test/support/stage-preparation.ts'

useSystemClock()

const { tolerance, maker, supplier } = PART_144

/** What the pages read of the batch's rounds. */
function pages(fixture: Awaited<ReturnType<typeof manualFixture>>, batchId: string, lotId: string) {
  const read = async <T>(path: string) => {
    const { status, value } = await fixture.http(path)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value as T
  }
  const run = (runId: string) => read<ManualRunDto>(`/runs/${runId}`)
  /** What the Batches page says of the batch's work. */
  const inbox = async () => {
    const { batches } = await read<InboxListDto>('/inbox')
    return batches.find(({ id }) => id === batchId)!.workflow!
  }
  return {
    run,
    lot: async () => {
      const { lots } = await read<OperatorReviewDto>(`/batches/${batchId}/operator-review`)
      return lots.find(({ lot_id }) => lot_id === lotId)!
    },
    part: async () => {
      const { records } = await read<BatchRecordsDto>(`/batches/${batchId}/records`)
      return records.find((item) => item.match_target)!
    },
    inbox,
    /** The rounds that ask for somebody, in the batch's attention and in the header. */
    needing: async () => {
      const { items, changes } = await read<BatchAttentionDto>(`/batches/${batchId}/attention`)
      const config = fixture.config as unknown as HeaderReadConfig
      const { work } = await headerWork(fixture.api.pool, config, batchId)
      const needs = work.flatMap((item) => (item.kind === 'import' ? (item.round_need ?? []) : []))
      // The Batches page names one of these rounds' needs, whichever round it is.
      const { round_need: need } = await inbox()
      assert.isTrue(need ? needs.includes(need) : needs.length === 0, `${need} of ${needs}`)
      return {
        failed: changes.failed,
        uncertain: changes.uncertain,
        listed: items.filter(({ group }) => group === 'result').map(({ route }) => route),
        header: work
          .filter((item) => item.kind === 'import' && item.round_need !== undefined)
          .map(({ id }) => id),
      }
    },
    /** How far the header says the batch's one round has got with InvenTree. */
    inventory: async () => {
      const config = fixture.config as unknown as HeaderReadConfig
      const { work } = await headerWork(fixture.api.pool, config, batchId)
      const [run] = work.filter(({ kind }) => kind === 'import')
      return run!.steps.find((step) => 'name' in step && step.name === 'inventory')!.state
    },
    /** What the header says every round needs, read outside any batch. */
    elsewhere: async () => {
      const config = fixture.config as unknown as HeaderReadConfig
      const { work } = await headerWork(fixture.api.pool, config)
      return work.flatMap((item) => (item.kind === 'import' ? [[item.id, item.round_need]] : []))
    },
    blocking: async () => {
      const { lots } = await read<ManualWorkspaceDto>(`/batches/${batchId}/manual`)
      return lots.find(({ lot_id }) => lot_id === lotId)!.issues.map(({ code }) => code)
    },
    effects: async (runId: string) => (await run(runId)).supported_effects!,
  }
}

describe('round-outcomes.service', () => {
  test('each page says what a refused round did, and which round took it up', async (t) => {
    const batch = await releasedBatch(t)
    const { accepted, companyPart, company, price, round, valueChange } = batch
    const { lot, part, effects, needing } = pages(batch.fixture, batch.batchId, batch.a)
    assert.notProperty(await lot(), 'last_round')
    await accepted(valueChange(tolerance, '1%'))
    const mouser = await company(supplier)
    await accepted(companyPart('supplier', { company: mouser, number: 'SKU-1' }))
    await price(REFUSED_PRICE)

    // The other lot is added, so the second round is all that is left of it.
    const first = await round([batch.a, batch.b])

    const one = { round_number: '1', run_id: first.runId }
    const refused = await lot()
    assert.isFalse(refused.approved)
    assert.deepEqual(refused.last_round, {
      ...one,
      outcome: 'not_made',
      rejected: true,
      refused_fields: ['purchase_price_currency'],
      live: false,
    })
    const changes = (await part()).part_changes!
    assert.deepEqual(
      changes.map(({ kind, last_planned, claimed_by }) => [kind, last_planned, claimed_by]),
      [
        ['parameter', { ...one, outcome: 'made', planned: '1%' }, undefined],
        ['supplier_part', { ...one, outcome: 'made', planned: 'SKU-1' }, undefined],
      ],
    )
    const ofOther = ({ operation_key: key, dependencies }: SupportedEffectResultDto) =>
      key === batch.b || dependencies.includes(batch.b)
    const again = new Map(
      (await effects(first.runId))
        .filter((effect) => !ofOther(effect))
        .map(({ kind, may_prepare_again }) => [kind, may_prepare_again]),
    )
    assert.isTrue(again.get('create_stock'))
    assert.isTrue(again.get('link_stock_barcode'))
    assert.isUndefined(again.get('parameter_change'))
    assert.deepEqual(await needing(), {
      failed: 1,
      uncertain: 0,
      listed: [`${batch.batchId}/changes/added/${first.runId}`],
      header: [first.runId],
    })

    await accepted(valueChange(tolerance, '2%', { base: '1%' }))
    assert.isTrue((await part()).part_changes![0]!.last_planned!.confirmed_since)
    await accepted(valueChange(tolerance, '1%', { base: '2%' }))
    await price(TAKEN_PRICE)
    await batch.setValue(tolerance, '5%')
    const runId = await batch.approved(await batch.prepared())
    // It has taken up what the first left, and nobody has queued it.
    assert.deepEqual(await needing(), {
      failed: 0,
      uncertain: 0,
      listed: [`${batch.batchId}/changes/added/${runId}`],
      header: [runId],
    })
    await batch.apply(runId)
    const second = { runId, states: await batch.states(runId) }

    const two = { round_number: '2', run_id: second.runId }
    const added = await lot()
    assert.isTrue(added.approved)
    const item = second.states.find(({ kind }) => kind === 'create_stock')!.remotePks[0]
    assert.deepEqual(added.last_round, { ...two, outcome: 'made', live: true, stock_item: item })
    const later = (await part()).part_changes!
    assert.deepEqual(later[0]!.last_planned, { ...two, outcome: 'made', planned: '1%' })
    // The second round left the supplier part out, since the first had added it.
    assert.deepEqual(later[1]!.last_planned, { ...one, outcome: 'made', planned: 'SKU-1' })
    assert.deepEqual(later[0]!.claimed_by, added.last_round)
    const earlier = await effects(first.runId)
    const stock = earlier.find(({ kind, rejected }) => kind === 'create_stock' && rejected)!
    assert.deepEqual(stock.prepared_again, two)
    assert.notProperty(stock, 'may_prepare_again')
    assert.isTrue((await effects(second.runId)).every((effect) => !effect.may_prepare_again))
    // All the first round fell short in is the second's.
    assert.deepEqual(await needing(), { failed: 0, uncertain: 0, listed: [], header: [] })
  })

  test('an added lot stays claimed once it can no longer be prepared as it is', async (t) => {
    const batch = await releasedBatch(t)
    const { blocking } = pages(batch.fixture, batch.batchId, batch.a)
    await batch.round()
    assert.include(await blocking(), 'original_contribution_already_approved')

    const current = await snapshotOf(batch.fixture, batch.batchId)
    await batch.accepted(settingsSave(current, { default_location: { mode: 'unset' } }))

    const codes = await blocking()
    assert.include(codes, 'location_required')
    assert.include(codes, 'original_contribution_already_approved')
  })

  test('a lot never sent names the step that ruled it out', async (t) => {
    const batch = await catalogueBatch(t)
    const { batch: snapshot, a } = batch.capture
    const { lot, effects } = pages(batch.fixture, snapshot.id, a.id)
    const { runId } = await importRounds(batch.fixture, batch).saidNotMade('part_drop_response')

    assert.deepEqual((await lot()).last_round, {
      round_number: '1',
      run_id: runId,
      outcome: 'not_made',
      ruled_out_by: { kind: 'create_part', conflict: 'create_not_made' },
      live: false,
    })
    const results = await effects(runId)
    const again = (kind: string) =>
      results.filter((effect) => effect.kind === kind).map((effect) => effect.may_prepare_again)
    assert.deepEqual(again('create_part'), [true])
    assert.isTrue(again('parameter').every(Boolean))
    // InvenTree has the category, so a later round uses it.
    assert.deepEqual(again('create_category'), [undefined])
  })

  test('Records and the lot say a Part is gone once another lot’s round finds it deleted', async (t) => {
    const batch = await catalogueBatch(t)
    const { batch: snapshot, a, b, partId } = batch.capture
    const { lot, run } = pages(batch.fixture, snapshot.id, a.id)
    await batch.edit({ kind: 'lot', id: b.id, part_subject_id: partId })
    const rounds = importRounds(batch.fixture, batch)
    const first = await rounds.round([a.id])
    const [pk] = first.states.find(({ kind }) => kind === 'create_part')!.remotePks
    const records = async () => {
      const { value } = await batch.fixture.http(`/batches/${snapshot.id}/records`)
      const all = (value as BatchRecordsDto).records
      return {
        made: all.flatMap(({ type, state, made_by }) =>
          made_by ? [[type, state, made_by.round_number, made_by.outcome]] : [],
        ),
        stock: all.find(({ type, lot_ids }) => type === 'stock_item' && lot_ids[0] === a.id)!.state,
      }
    }
    const OF_PART = ['part', 'manufacturer_part', 'parameter']
    const saying = (state: string, outcome: string) =>
      OF_PART.map((type) => [type, state, '1', outcome])
    const before = await records()
    assert.includeDeepMembers(before.made, saying('exists', 'made'))
    assert.strictEqual(before.stock, 'exists')

    const second = await rounds.approved(await batch.prepared([b.id]))
    await batch.fake.deletePart(pk!)
    await rounds.apply(second)

    const after = await records()
    assert.includeDeepMembers(after.made, saying('new', 'gone'))
    assert.strictEqual(after.stock, 'new')
    // The category it was in is still there.
    assert.deepInclude(after.made, ['category', 'exists', '1', 'made'])
    const own = (await lot()).last_round!
    assert.deepInclude(own, { round_number: '1', outcome: 'gone', live: true })
    // Neither round's own page says the Part is ready, in its Parts or in its rows.
    for (const runId of [first.runId, second]) {
      const { part_outputs: parts } = await run(runId)
      assert.deepInclude(parts![0], { remote_pks: [pk], deleted: true, usable: false })
    }
    const rows = (await run(first.runId)).supported_effects!
    assert.isTrue(rows.find(({ kind }) => kind === 'create_stock')!.parent_deleted)
  })

  test('a lot whose new location lost its parent names that step, and all of it can go again', async (t) => {
    const batch = await releasedBatch(t)
    const { lot, effects } = pages(batch.fixture, batch.batchId, batch.a)
    await batch.inNewLocation('43')
    const runId = await batch.approved(await batch.prepared())
    await batch.fake.deleteOwnRecord('location', '43')
    await batch.apply(runId)

    assert.deepEqual((await lot()).last_round, {
      round_number: '1',
      run_id: runId,
      outcome: 'not_made',
      target_deleted: true,
      ruled_out_by: { kind: 'create_location', target_deleted: true },
      live: false,
    })
    const results = await effects(runId)
    const of = (kind: string) => results.find((effect) => effect.kind === kind)!
    assert.strictEqual(of('create_stock').deleted_need, of('create_location').operation_key)
    assert.notProperty(of('create_location'), 'deleted_need')
    // The barcode and the photo wait for the lot, and go with it.
    for (const { kind, may_prepare_again } of results) {
      assert.isTrue(may_prepare_again, kind)
    }
    assert.includeMembers(
      results.map(({ kind }) => String(kind)),
      ['link_stock_barcode'],
    )
  })
})

describe('when a round stops asking for somebody', () => {
  /** Round 1, whose value change stops because someone set the value first. */
  async function stoppedChange(t: TestContext, price: typeof REFUSED_PRICE | typeof TAKEN_PRICE) {
    const batch = await releasedBatch(t)
    const page = pages(batch.fixture, batch.batchId, batch.a)
    await batch.accepted(batch.valueChange(tolerance, '1%'))
    await batch.price(price)
    const runId = await batch.approved(await batch.prepared())
    await batch.setValue(tolerance, '2%')
    await batch.apply(runId)
    await finishRound(batch.fixture.db.pool, batch, runId)
    const change = async () =>
      (await page.effects(runId)).find(({ kind }) => kind === 'parameter_change')!
    assert.strictEqual((await change()).conflict, 'existing_value_changed')
    const asks = async () => (await page.needing()).header.includes(runId)
    const clear = () => batch.accepted(batch.valueChange(tolerance, null, { base: '1%' }))
    return { ...batch, page, runId, change, asks, clear }
  }

  test('a change no round made asks until it is cleared, also once its lot is added', async (t) => {
    for (const price of [REFUSED_PRICE, TAKEN_PRICE]) {
      const { a, change, asks, clear, round, ...batch } = await stoppedChange(t, price)
      assert.deepEqual((await change()).wanted_by, [a])
      assert.isTrue(await asks())
      await clear()
      assert.deepEqual((await change()).wanted_by, [])
      assert.isTrue((await change()).needs_nobody)
      // The refused lot is still to be added.
      assert.strictEqual(await asks(), price === REFUSED_PRICE)
      if (price === REFUSED_PRICE) {
        await batch.price(TAKEN_PRICE)
        await round()
        assert.isFalse(await asks())
      }
    }
  })

  test('a change replaced by another value needs nobody', async (t) => {
    const { accepted, asks, change, valueChange } = await stoppedChange(t, TAKEN_PRICE)
    await accepted(valueChange({ ...tolerance, data: '2%' }, '3%', { base: '1%' }))
    assert.isTrue((await change()).needs_nobody)
    assert.isFalse(await asks())
  })

  test('a change is unwanted on a new Part, and stands with no Part unless it was cleared', async (t) => {
    const { a, accepted, change, clear, ...batch } = await stoppedChange(t, REFUSED_PRICE)
    const { lots, parts } = await snapshotOf(batch.fixture, batch.batchId)
    const id = lots.find((lot) => lot.id === a)!.part_subject_id
    const { choice } = parts.find((part) => part.id === id)!
    const use = (to: object) => accepted({ kind: 'part', id, choice: to })
    const wanted = async () => (await change()).wanted_by
    const spec = {
      name: 'Another Part',
      category: await observe(batch.fixture, batch.batchId, 'category', '90'),
      parameters: [],
      manufacturer: null,
      supplier: null,
      tags: [],
    }

    assert.isTrue((await change()).may_prepare_again)
    await use({ mode: 'unknown' })
    assert.deepEqual(await wanted(), [a])
    assert.notProperty(await change(), 'may_prepare_again')
    await use({ mode: 'create', spec })
    assert.deepEqual(await wanted(), [])
    await use(choice)
    assert.deepEqual(await wanted(), [a])
    await clear()
    await use({ mode: 'unknown' })
    assert.deepEqual(await wanted(), [])
  })

  test('another lot’s value for the same parameter in a later round is no answer', async (t) => {
    const batch = await releasedBatch(t)
    const { a, b, accepted, price, valueChange } = batch
    const page = pages(batch.fixture, batch.batchId, a)
    await accepted(valueChange(tolerance, '1%'))
    await price(TAKEN_PRICE)
    await price(REFUSED_PRICE, b)
    const runId = await batch.approved(await batch.prepared([a, b]))
    await batch.setValue(tolerance, '2%')
    await batch.apply(runId)
    await finishRound(batch.fixture.db.pool, batch, runId)

    const changed = { ...tolerance, data: '2%' }
    await accepted(valueChange(changed, '3%', { lot_id: b }))
    await price(TAKEN_PRICE, b)
    await batch.round([b])
    const change = async () =>
      (await page.effects(runId)).find(({ kind }) => kind === 'parameter_change')!
    const unmade = await change()
    assert.strictEqual(unmade.certainty, 'none')
    assert.notProperty(unmade, 'prepared_again')
    assert.deepEqual(unmade.wanted_by, [a])
    assert.strictEqual(roundNeed(await page.run(runId)), 'not_made')

    await accepted(valueChange(changed, null, { base: '1%' }))
    assert.isNull(roundNeed(await page.run(runId)))
  })

  test('a value of a Part its round made asks after a later round adds the lot, since it goes in by hand', async (t) => {
    const batch = await catalogueBatch(t)
    const { batch: snapshot, a, b, partId } = batch.capture
    const page = pages(batch.fixture, snapshot.id, a.id)
    await batch.edit({ kind: 'lot', id: b.id, part_subject_id: partId })
    const rounds = importRounds(batch.fixture, batch)
    const first = await rounds.approved(await batch.prepared([a.id]))
    await loseSends(batch.fixture.db.pool, rounds, first, (kind) =>
      ['parameter', 'create_stock'].includes(kind),
    )
    const { runId } = await rounds.round([a.id])

    assert.strictEqual((await page.lot()).last_round!.run_id, runId)
    const unmade = async () => {
      const values = (await page.effects(first)).filter(({ kind }) => kind === 'parameter')
      assert.isNotEmpty(values)
      return values
    }
    const made = (await page.effects(first)).find(({ kind }) => kind === 'create_part')!
    const on = { model: 'part' as const, pk: made.remote_pks[0]! }
    for (const value of await unmade()) {
      assert.strictEqual(value.conflict, 'create_not_made')
      assert.notProperty(value, 'prepared_again')
      assert.notProperty(value, 'needs_nobody')
      assert.deepEqual(value.goes_on, on)
    }
    assert.strictEqual(roundNeed(await page.run(first)), 'not_made')

    // Another lot's round finds the Part deleted.
    const last = await rounds.approved(await batch.prepared([b.id]))
    await batch.fake.deletePart(on.pk)
    await rounds.apply(last)
    for (const value of await unmade()) {
      assert.deepEqual(value.goes_on, { ...on, deleted: true })
    }
  })

  test('an image asks while it is the one its lot chose, whatever a later round sends', async (t) => {
    const batch = await releasedBatch(t)
    const { fixture, batchId, a, b, price } = batch
    const { pool } = fixture.db
    const page = pages(fixture, batchId, a)
    const partImage = (image: string | null) =>
      pool.query('UPDATE fake_part SET image = $1 WHERE pk = 144', [image])
    await partImage(null)
    const [first, second, photo] = await crops(fixture, batchId, a, 3)
    await confirmImages(fixture, batchId, a, first!, [photo!])
    await price(TAKEN_PRICE)
    const runId = await batch.approved(await batch.prepared([a]))
    // Somebody gives the Part an image before the round does, and takes it away again.
    await partImage('/media/part_images/r.png')
    await batch.apply(runId)
    await finishRound(pool, batch, runId)
    await partImage(null)
    const image = async () => (await page.effects(runId)).find(({ kind }) => kind === 'part_image')!
    assert.deepEqual((await image()).wanted_by, [a])

    const [other, otherPhoto] = await crops(fixture, batchId, b, 2)
    await confirmImages(fixture, batchId, b, other!, [otherPhoto!])
    await price(TAKEN_PRICE, b)
    const later = await batch.round([b])
    assert.include(
      (await page.effects(later.runId)).map(({ kind }) => kind),
      'part_image',
    )
    assert.notProperty(await image(), 'prepared_again')
    assert.strictEqual(roundNeed(await page.run(runId)), 'not_made')

    await confirmImages(fixture, batchId, a, second!, [photo!])
    assert.deepEqual((await image()).wanted_by, [])
    assert.isNull(roundNeed(await page.run(runId)))
  })

  for (const outcome of ['gave the Part one', 'found the Part had one']) {
    test(`an image isn’t offered again once another lot’s round ${outcome}`, async (t) => {
      const batch = await releasedBatch(t)
      const { fixture, batchId, a, b, price } = batch
      const { pool } = fixture.db
      const page = pages(fixture, batchId, a)
      const partImage = (value: string | null) =>
        pool.query('UPDATE fake_part SET image = $1 WHERE pk = 144', [value])
      await partImage(null)
      const [image, photo] = await crops(fixture, batchId, a, 2)
      await confirmImages(fixture, batchId, a, image!, [photo!])
      const [other, otherPhoto] = await crops(fixture, batchId, b, 2)
      await confirmImages(fixture, batchId, b, null, [otherPhoto!])
      await price(REFUSED_PRICE)
      await price(REFUSED_PRICE, b)
      const runId = await batch.approved(await batch.prepared([a, b]))
      // Somebody gives the Part an image before the round does, and takes it away again.
      await partImage('/media/part_images/r.png')
      await batch.apply(runId)
      await finishRound(pool, batch, runId)
      await partImage(null)
      const step = async () =>
        (await page.effects(runId)).find(({ kind }) => kind === 'part_image')!
      assert.isTrue((await step()).may_prepare_again)

      await confirmImages(fixture, batchId, b, other!, [otherPhoto!])
      await price(TAKEN_PRICE, b)
      const later = await batch.approved(await batch.prepared([b]))
      if (outcome === 'found the Part had one') {
        await partImage('/media/part_images/r.png')
      }
      await batch.apply(later)
      await finishRound(pool, batch, later)
      const sent = (await page.effects(later)).find(({ kind }) => kind === 'part_image')
      assert.strictEqual(sent!.certainty, outcome === 'gave the Part one' ? 'confirmed' : 'none')
      assert.deepEqual((await step()).wanted_by, [a])
      for (const fact of ['may_prepare_again', 'prepared_again', 'needs_nobody']) {
        assert.notProperty(await step(), fact)
      }
      // Preparation sends a Part that has an image no other.
      const { partImages } = await batch.plan(await batch.prepared([a]))
      assert.isEmpty(partImages)
    })
  }

  test('a photo replaced before its lot went again is asked for only once chosen again', async (t) => {
    const batch = await releasedBatch(t)
    const { fixture, batchId, a, price, round } = batch
    const page = pages(fixture, batchId, a)
    const [first, second] = await crops(fixture, batchId, a, 2)
    await confirmImages(fixture, batchId, a, null, [first!])
    await price(REFUSED_PRICE)
    const { runId } = await round()
    const photo = async () =>
      (await page.effects(runId)).find(({ kind }) => kind === 'stock_attachment')!
    assert.deepEqual((await photo()).wanted_by, [a])

    await confirmImages(fixture, batchId, a, null, [second!])
    await price(TAKEN_PRICE)
    const { states } = await round()
    const [item] = states.find(({ kind }) => kind === 'create_stock')!.remotePks
    assert.deepEqual((await photo()).wanted_by, [])
    assert.isNull(roundNeed(await page.run(runId)))
    await confirmImages(fixture, batchId, a, null, [first!])
    const again = await photo()
    assert.deepEqual(again.wanted_by, [a])
    assert.deepEqual(again.goes_on, { model: 'stockitem', pk: item! })
    assert.strictEqual(roundNeed(await page.run(runId)), 'not_made')
  })

  test('a split lot’s photo asks until every half that wants it went into a round with it', async (t) => {
    const batch = await releasedBatch(t)
    const { fixture, batchId, a, price, round } = batch
    const page = pages(fixture, batchId, a)
    const original = await seedOriginal(fixture, batchId, 'image/png', [a])
    const shared = await seedCrop(fixture, batchId, original)
    await confirmImages(fixture, batchId, a, null, [shared])
    await price(REFUSED_PRICE)
    const { runId } = await round()
    const photo = async () =>
      (await page.effects(runId)).find(({ kind }) => kind === 'stock_attachment')!

    await splitLot(batch, a)
    const { lots } = await snapshotOf(fixture, batchId)
    const halves = lots.filter(({ label }) => label.startsWith('Half')).map(({ id }) => id)
    for (const half of halves) {
      await linkOriginal(fixture, batchId, original.evidence, half)
    }
    const addWith = async (lot: string, image: string) => {
      await confirmImages(fixture, batchId, lot, null, [image])
      await price(TAKEN_PRICE, lot)
      await batch.decide(lot)
      return round([lot])
    }
    const [one, two] = halves as [string, string]
    const { runId: later } = await addWith(one, shared)
    assert.deepEqual((await photo()).wanted_by, [two])
    assert.notProperty(await photo(), 'prepared_again')
    assert.notProperty(await photo(), 'needs_nobody')

    // Added with another photo, it has chosen not to have this one, until it chooses it again.
    const [another] = await crops(fixture, batchId, two, 1)
    await addWith(two, another!)
    assert.deepEqual((await photo()).prepared_again, { round_number: '2', run_id: later })
    assert.isNull(roundNeed(await page.run(runId)))
    await confirmImages(fixture, batchId, two, null, [shared])
    assert.deepEqual((await photo()).wanted_by, [two])
    assert.notProperty(await photo(), 'prepared_again')
    assert.strictEqual(roundNeed(await page.run(runId)), 'not_made')
  })

  test('a merged lot’s photo is taken up by the round that has it, also once that failed', async (t) => {
    const batch = await releasedBatch(t)
    const { fixture, batchId, a, b, price, round } = batch
    const page = pages(fixture, batchId, a)
    const original = await seedOriginal(fixture, batchId, 'image/png', [a])
    const image = await seedCrop(fixture, batchId, original)
    await confirmImages(fixture, batchId, a, null, [image])
    await price(REFUSED_PRICE)
    await price(REFUSED_PRICE, b)
    const { runId: first } = await round([a, b])
    const photo = async (runId: string) =>
      (await page.effects(runId)).find(
        ({ kind, wanted_by: lots }) => kind === 'stock_attachment' && lots!.length,
      )!

    const before = await snapshotOf(fixture, batchId)
    await mergeLots(batch, [a, b], before.lots.find(({ id }) => id === a)!.part_subject_id!)
    const merged = (await snapshotOf(fixture, batchId)).lots.find(
      ({ label }) => label === 'Merged',
    )!.id
    await linkOriginal(fixture, batchId, original.evidence, merged)
    await confirmImages(fixture, batchId, merged, null, [image])
    assert.deepEqual((await photo(first)).wanted_by, [merged])
    await price(REFUSED_PRICE, merged)
    await batch.decide(merged)
    const { runId: second } = await round([merged])

    const taken = { round_number: '2', run_id: second }
    assert.deepEqual((await photo(first)).prepared_again, taken)
    assert.isTrue((await photo(second)).may_prepare_again)
    await splitLot(batch, merged)
    assert.deepEqual((await photo(first)).prepared_again, taken)
    assert.lengthOf((await photo(second)).wanted_by!, 2)
    assert.strictEqual(roundNeed(await page.run(second)), 'not_made')
  })

  test('a new Part’s file is asked for only while it is chosen, also once the Part is made', async (t) => {
    const batch = await catalogueBatch(t)
    const { batch: snapshot, a } = batch.capture
    const { fixture } = batch
    const page = pages(fixture, snapshot.id, a.id)
    const pdf = await seedOriginal(fixture, snapshot.id, 'application/pdf')
    await selectDatasheet(fixture, snapshot.id, a.id, pdf)
    const rounds = importRounds(fixture, batch)
    const first = await rounds.approved(await batch.prepared([a.id]))
    await loseSends(fixture.db.pool, rounds, first, (kind) => kind === 'create_part')
    const file = async () =>
      (await page.effects(first)).find(({ kind }) => kind === 'part_attachment')!
    assert.deepEqual((await file()).wanted_by, [a.id])

    await selectDatasheet(fixture, snapshot.id, a.id, 'declined')
    await rounds.round([a.id])
    assert.deepEqual((await file()).wanted_by, [])
    assert.isTrue((await file()).needs_nobody)
    assert.isNull(roundNeed(await page.run(first)))
    await selectDatasheet(fixture, snapshot.id, a.id, pdf)
    assert.deepEqual((await file()).wanted_by, [a.id])
    assert.strictEqual(roundNeed(await page.run(first)), 'not_made')
  })

  test('a new Part’s file was prepared again by a round that failed too, though the draft changed', async (t) => {
    const batch = await catalogueBatch(t)
    const { batch: snapshot, a, partId } = batch.capture
    const { fixture } = batch
    const page = pages(fixture, snapshot.id, a.id)
    const pdf = await seedOriginal(fixture, snapshot.id, 'application/pdf')
    await selectDatasheet(fixture, snapshot.id, a.id, pdf)
    const rounds = importRounds(fixture, batch)
    const losing = async () => {
      const runId = await rounds.approved(await batch.prepared([a.id]))
      await loseSends(fixture.db.pool, rounds, runId, (kind) => kind === 'create_part')
      return runId
    }
    const file = async (runId: string) =>
      (await page.effects(runId)).find(({ kind }) => kind === 'part_attachment')!
    const first = await losing()
    const { choice } = batch.capture.batch.parts.find(({ id }) => id === partId)!
    assert(choice.mode === 'create')
    const spec = { ...choice.spec, description: 'Erasable memory' }
    await batch.edit({ kind: 'part', id: partId, choice: { mode: 'create', spec } })
    const second = await losing()

    // The key of a new Part's file has a digest of the draft in it.
    assert.notStrictEqual((await file(first)).operation_key, (await file(second)).operation_key)
    assert.deepEqual((await file(first)).prepared_again, { round_number: '2', run_id: second })
    assert.isTrue((await file(second)).may_prepare_again)
    assert.isNull(roundNeed(await page.run(first)))
  })

  test('a new Part’s file is taken up by the round that sends it, though another made the Part', async (t) => {
    const batch = await catalogueBatch(t)
    const { batch: snapshot, a } = batch.capture
    const { fixture } = batch
    const { pool } = fixture.db
    const page = pages(fixture, snapshot.id, a.id)
    const pdf = await seedOriginal(fixture, snapshot.id, 'application/pdf')
    const choose = (choice: typeof pdf | 'declined') =>
      selectDatasheet(fixture, snapshot.id, a.id, choice)
    const rounds = importRounds(fixture, batch)
    const losing = async (lost: string) => {
      const runId = await rounds.approved(await batch.prepared([a.id]))
      await loseSends(pool, rounds, runId, (kind) => kind === lost)
      return runId
    }

    await choose(pdf)
    const first = await losing('create_part')
    await choose('declined')
    const second = await losing('create_stock')
    await choose(pdf)
    assert.strictEqual(roundNeed(await page.run(first)), 'not_made')
    await rounds.round([a.id])

    const open = async () =>
      (await page.effects(first))
        .filter((step) => step.certainty === 'none' && !step.prepared_again && !step.needs_nobody)
        .map(({ kind }) => kind)
    const file = (await page.effects(first)).find(({ kind }) => kind === 'part_attachment')!
    assert.strictEqual(file.prepared_again?.round_number, '3')
    // No round adds a datasheet to a manufacturer part made before, so that one is still missing.
    assert.deepEqual(await open(), ['manufacturer_datasheet'])
    const [sheet] = (await page.effects(first)).filter((step) => step.goes_on)
    const maker = (await page.effects(second)).find(({ kind }) => kind === 'manufacturer')!
    assert.strictEqual(sheet?.kind, 'manufacturer_datasheet')
    assert.deepEqual(sheet.goes_on, { model: 'manufacturerpart', pk: maker.remote_pks[0]! })
    await choose('declined')
    assert.deepEqual(await open(), [])
    assert.isNull(roundNeed(await page.run(first)))
  })

  /** A lot on the Part another lot's round made, and the round that made neither that nor its PDF. */
  async function onPartMadeSince(t: TestContext) {
    const fixture = await stageFixture(t, { categories: [{ pk: 81, name: 'Components' }] })
    const maker = { pk: Number(MAKER), name: 'Yageo', is_manufacturer: true, is_supplier: false }
    await fixture.fake.seedCatalogue({ companies: [maker] })
    const { batchId, lots } = await draftLots(fixture)
    const [a, b] = lots as [string, string]
    await settle(fixture)
    const photos = new Map<string, Awaited<ReturnType<typeof crops>>[number]>()
    for (const lot of lots) {
      const [image, photo] = await crops(fixture, batchId, lot, 2)
      photos.set(lot, photo!)
      await confirmImages(fixture, batchId, lot, image!, [photo!])
    }
    const page = pages(fixture, batchId, a)
    const rounds = importRounds(fixture, {
      prepared: (selected = [a]) => prepared(fixture, batchId, selected),
      approve: approveOf(fixture),
    })
    const book = await seedOriginal(fixture, batchId, 'application/pdf')
    const pdf = await seedPages(fixture, batchId, book)
    await selectDatasheet(fixture, batchId, a, pdf)
    await settle(fixture)
    const first = await rounds.approved(await prepared(fixture, batchId, [a]))
    await loseSends(fixture.db.pool, rounds, first, (kind) => kind === 'create_part')
    await selectDatasheet(fixture, batchId, a, 'declined')
    const { states } = await rounds.round([b])
    const made = states.find(({ kind }) => kind === 'create_part')!.remotePks[0]!

    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a] })
    await settle(fixture)
    await answer(fixture, batchId, a, 'fill_gaps_1')
    await selectDatasheet(fixture, batchId, a, pdf)
    const step = async (kind: string) =>
      (await page.effects(first)).find((item) => item.kind === kind)!
    return { fixture, batchId, a, photos, page, rounds, first, made, step }
  }

  test('a new Part’s files are taken up once its lot uses the Part another lot’s round made', async (t) => {
    const world = await onPartMadeSince(t)
    const { fixture, batchId, a, photos, page, rounds, first, made, step } = world
    const sheet = () => step('manufacturer_datasheet')
    // Nothing is sent to a manufacturer part the lot hasn't chosen.
    assert.deepEqual((await sheet()).wanted_by, [a])
    assert.notProperty(await sheet(), 'may_prepare_again')
    const company = await observe(fixture, batchId, 'company', MAKER)
    await edit(fixture, batchId, {
      kind: 'confirm_company_part',
      lot_id: a,
      part_pk: made,
      role: 'manufacturer',
      choice: { company, number: MPN },
      base: null,
    })
    const files = async (kind: string, fact: 'may_prepare_again' | 'prepared_again') =>
      (await page.effects(first))
        .filter((item) => item.kind === kind)
        .map((item) => [item.wanted_by, Boolean(item[fact])])
    // A Part InvenTree has gets the pages alone, and its manufacturer part the whole document too.
    const both = [
      [[a], true],
      [[a], true],
    ]
    const pagesOnly = [
      [[a], true],
      [[a], false],
    ]
    // Another round has the new Part, so only a file of its own claim is offered.
    assert.notProperty(await sheet(), 'may_prepare_again')
    assert.sameDeepMembers(await files('part_attachment', 'may_prepare_again'), pagesOnly)
    assert.notProperty(await step('part_image'), 'may_prepare_again')
    const { states: last } = await rounds.round([a])
    const kinds = last.map(({ kind }) => kind)
    assert.includeMembers(kinds, ['manufacturer_datasheet', 'datasheet_fill'])
    assert.notInclude(kinds, 'add_manufacturer_part')
    assert.notInclude(kinds, 'part_attachment')
    assert.deepEqual(await files('manufacturer_datasheet', 'prepared_again'), both)
    assert.sameDeepMembers(await files('part_attachment', 'prepared_again'), pagesOnly)

    // The other lot's round gave the Part its image, so this lot's asks until it is cleared. So
    // does the whole document the Part itself didn't get.
    await selectDatasheet(fixture, batchId, a, 'declined')
    assert.strictEqual(roundNeed(await page.run(first)), 'not_made')
    await confirmImages(fixture, batchId, a, null, [photos.get(a)!])
    assert.isNull(roundNeed(await page.run(first)))
  })

  test('a datasheet is still asked for once its lot is added with no manufacturer part chosen', async (t) => {
    const { fixture, batchId, a, rounds, step } = await onPartMadeSince(t)
    const { states } = await rounds.round([a])
    assert.notInclude(
      states.map(({ kind }) => kind),
      'manufacturer_datasheet',
    )
    assert.deepEqual((await step('manufacturer_datasheet')).wanted_by, [a])
    assert.notProperty(await step('manufacturer_datasheet'), 'needs_nobody')
    await selectDatasheet(fixture, batchId, a, 'declined')
    assert.isTrue((await step('manufacturer_datasheet')).needs_nobody)
  })

  test('a change needs nobody once the lot that asked for it is excluded, whatever another is', async (t) => {
    const batch = await releasedBatch(t)
    const page = pages(batch.fixture, batch.batchId, batch.a)
    await batch.accepted(batch.valueChange(tolerance, '1%'))
    await batch.price(REFUSED_PRICE)
    await batch.price(REFUSED_PRICE, batch.b)
    const runId = await batch.approved(await batch.prepared([batch.a, batch.b]))
    await batch.setValue(tolerance, '2%')
    await batch.apply(runId)
    await finishRound(batch.fixture.db.pool, batch, runId)

    const exclude = async (lot: string) => {
      await batch.accepted({ kind: 'lot_exclusion', lot_id: lot, reason: 'Counted twice' })
      const run = await page.run(runId)
      const change = run.supported_effects!.find(({ kind }) => kind === 'parameter_change')!
      return [change.needs_nobody, roundNeed(run)]
    }
    assert.deepEqual(await exclude(batch.b), [undefined, 'not_made'])
    assert.deepEqual(await exclude(batch.a), [true, null])
  })

  test('a change two lots chose names only the one still to be added', async (t) => {
    const batch = await releasedBatch(t)
    const { a, b, accepted, price, valueChange } = batch
    const page = pages(batch.fixture, batch.batchId, a)
    for (const lot of [a, b]) {
      await accepted(valueChange(tolerance, '1%', { lot_id: lot }))
    }
    await price(TAKEN_PRICE)
    await price(REFUSED_PRICE, b)
    const runId = await batch.approved(await batch.prepared([a, b]))
    await batch.setValue(tolerance, '2%')
    await batch.apply(runId)
    await finishRound(batch.fixture.db.pool, batch, runId)
    const change = (await page.effects(runId)).find(({ kind }) => kind === 'parameter_change')!
    assert.isTrue(change.may_prepare_again)
    assert.deepEqual(change.wanted_by, [b])
  })

  test('what a split lot wanted is wanted by what it went into, until a round has those', async (t) => {
    const { a, change, asks, ...batch } = await stoppedChange(t, REFUSED_PRICE)
    await splitLot(batch, a)
    const { lots } = await snapshotOf(batch.fixture, batch.batchId)
    const halves = lots.filter(({ label }) => label.startsWith('Half')).map(({ id }) => id)
    const split = await change()
    assert.sameMembers(split.wanted_by!, halves)
    assert.notProperty(split, 'may_prepare_again')
    assert.isTrue(await asks())
    for (const [index, lot] of halves.entries()) {
      await batch.accepted({ kind: 'lot_exclusion', lot_id: lot, reason: 'Counted twice' })
      assert.strictEqual(await asks(), index === 0)
    }
  })

  test('a split lot’s change asks once one half’s round failed too and that half is excluded', async (t) => {
    const { a, change, asks, ...batch } = await stoppedChange(t, REFUSED_PRICE)
    const { fixture, batchId } = batch
    await splitLot(batch, a)
    const { lots } = await snapshotOf(fixture, batchId)
    const half = lots.find(({ label }) => label === 'Half one')!.id
    await batch.decide(half)
    await confirmImages(fixture, batchId, half, null, await crops(fixture, batchId, half, 1))
    const held = { ...tolerance, data: '2%' }
    await batch.accepted(batch.valueChange(held, '1%', { lot_id: half }))
    await batch.price(REFUSED_PRICE, half)
    await batch.decide(half)
    const runId = await batch.approved(await batch.prepared([half]))
    await batch.setValue(tolerance, '3%')
    await batch.apply(runId)
    await finishRound(fixture.db.pool, batch, runId)

    await batch.accepted({ kind: 'lot_exclusion', lot_id: half, reason: 'Counted twice' })
    assert.notProperty(await change(), 'prepared_again')
    assert.notProperty(await change(), 'needs_nobody')
    assert.isTrue(await asks())
  })

  test('a made Part’s missing maker asks once a later round failed to add it too, whatever its lot', async (t) => {
    const fixture = await stageFixture(t, { categories: [{ pk: 81, name: 'Components' }] })
    const company = { pk: Number(MAKER), name: 'Yageo', is_manufacturer: true, is_supplier: false }
    await fixture.fake.seedCatalogue({ companies: [company] })
    const { batchId, lots } = await draftLots(fixture)
    const [a] = lots as [string, string]
    await settle(fixture)
    const [image, photo] = await crops(fixture, batchId, a, 2)
    await confirmImages(fixture, batchId, a, image!, [photo!])
    const page = pages(fixture, batchId, a)
    const rounds = importRounds(fixture, {
      prepared: (selected = [a]) => prepared(fixture, batchId, selected),
      approve: approveOf(fixture),
    })
    const losing = async (maker: string) => {
      const runId = await rounds.approved(await prepared(fixture, batchId, [a]))
      await loseSends(fixture.db.pool, rounds, runId, (kind) =>
        [maker, 'create_stock'].includes(kind),
      )
      return runId
    }
    const first = await losing('manufacturer')
    const step = async (kind: string) =>
      (await page.effects(first)).find((item) => item.kind === kind)!
    const made = (await step('create_part')).remote_pks[0]!

    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a] })
    await settle(fixture)
    await answer(fixture, batchId, a, 'fill_gaps_1')
    await edit(fixture, batchId, {
      kind: 'confirm_company_part',
      lot_id: a,
      part_pk: made,
      role: 'manufacturer',
      choice: { company: await observe(fixture, batchId, 'company', MAKER), number: MPN },
      base: null,
    })
    const second = await losing('add_manufacturer_part')
    await edit(fixture, batchId, { kind: 'lot_exclusion', lot_id: a, reason: 'Counted twice' })
    assert.isNull(roundNeed(await page.run(second)))
    assert.notProperty(await step('manufacturer'), 'prepared_again')
    assert.strictEqual(roundNeed(await page.run(first)), 'not_made')
  })

  test('a supplier part of a manufacturer part InvenTree has goes again for its own lot only', async (t) => {
    const batch = await releasedBatch(t)
    const { a, fixture, batchId, companyPart, accepted } = batch
    const page = pages(fixture, batchId, a)
    const yageo = await batch.company(maker)
    const sku = { company: await batch.company(supplier), number: 'SKU-1' }
    await accepted(companyPart('manufacturer', { company: yageo, number: 'MPN-1' }))
    await accepted(companyPart('supplier', sku))
    await batch.price(REFUSED_PRICE)
    const lose = async () => {
      const runId = await batch.approved(await batch.prepared())
      await loseSends(fixture.db.pool, batch, runId, (kind) => kind === 'add_supplier_part')
      return runId
    }
    // The first round adds the manufacturer part, so the second has only its number.
    await lose()
    const second = await lose()
    const step = async () =>
      (await page.effects(second)).find(({ kind }) => kind === 'add_supplier_part')!
    assert.isTrue((await step()).may_prepare_again)

    await splitLot(batch, a)
    const { lots } = await snapshotOf(fixture, batchId)
    const half = lots.find(({ label }) => label === 'Half one')!.id
    await batch.decide(half)
    await accepted(companyPart('supplier', sku, { lot_id: half }))
    const other = { company: yageo, number: 'MPN-2' }
    await accepted(companyPart('manufacturer', other, { lot_id: half }))
    assert.include((await step()).wanted_by!, half)
    assert.notProperty(await step(), 'may_prepare_again')
    assert.notProperty(await step(), 'needs_nobody')
  })

  test('a round that had a split lot still took the change up once that lot is split too', async (t) => {
    const { a, change, page, runId: first, ...batch } = await stoppedChange(t, REFUSED_PRICE)
    const { fixture, batchId } = batch
    await splitLot(batch, a)
    const { lots } = await snapshotOf(fixture, batchId)
    const half = lots.find(({ label }) => label === 'Half one')!.id
    await batch.decide(half)
    await confirmImages(fixture, batchId, half, null, await crops(fixture, batchId, half, 1))
    const held = { ...tolerance, data: '2%' }
    await batch.accepted(batch.valueChange(held, '1%', { lot_id: half }))
    // Only a lot the round had is offered a step, though this half's round takes the change up.
    assert.include((await change()).wanted_by!, half)
    assert.notProperty(await change(), 'needs_nobody')
    for (const step of await page.effects(first)) {
      assert.notProperty(step, 'may_prepare_again', step.kind)
    }
    await batch.price(REFUSED_PRICE, half)
    await batch.decide(half)
    const { runId } = await batch.round([half])

    assert.deepEqual((await change()).prepared_again, { round_number: '2', run_id: runId })
    await splitLot(batch, half)
    assert.deepEqual((await change()).prepared_again, { round_number: '2', run_id: runId })
  })

  test('a refused lot stops asking while it is excluded', async (t) => {
    const batch = await releasedBatch(t)
    const { needing } = pages(batch.fixture, batch.batchId, batch.a)
    await batch.price(REFUSED_PRICE)
    const { runId } = await batch.round()
    const exclude = (reason: string | null) =>
      batch.accepted({ kind: 'lot_exclusion', lot_id: batch.a, reason })
    assert.deepEqual((await needing()).header, [runId])
    await exclude('Counted twice')
    assert.deepEqual((await needing()).header, [])
    await exclude(null)
    assert.deepEqual((await needing()).header, [runId])

    // Split while excluded, the lots it becomes are still to be added.
    await exclude('Counted twice')
    await splitLot(batch, batch.a)
    assert.deepEqual((await needing()).header, [runId])
  })
})

describe('a round’s provenance files', () => {
  test('never make the round need somebody, whether they wait, are sent, stopped or done', async (t) => {
    const batch = await releasedBatch(t)
    const { fixture } = batch
    const { needing } = pages(fixture, batch.batchId, batch.a)
    const runId = await batch.approved(await batch.prepared([batch.a]))
    const files = async () => (await readRun(fixture, runId)).record_files!
    const nobody = { failed: 0, uncertain: 0, listed: [], header: [] }
    const assertNobody = async (expected: Partial<Awaited<ReturnType<typeof files>>>) => {
      assert.deepInclude(await files(), expected)
      assert.deepEqual(await needing(), nobody)
    }

    await applyDispatched(fixture, await startRun(fixture, runId))
    await assertNobody({ state: 'queued', ended: null, attached: 0 })

    const { revision } = await readRun(fixture, runId)
    const stop = await fixture.http(`/runs/${runId}/stop-record-files`, {
      expected_run_revision: revision,
    })
    assert.strictEqual(stop.status, 200, JSON.stringify(stop.value))
    await assertNobody({ state: 'stopping' })
    await sendFiles(fixture)
    await assertNobody({ state: 'ended', ended: 'stopped', attached: 0 })

    const again = await fixture.http(`/runs/${runId}/attach-record-files`, {
      expected_run_revision: (await readRun(fixture, runId)).revision,
    })
    assert.strictEqual(again.status, 200, JSON.stringify(again.value))
    let sending = false
    await sendFiles(fixture, {
      checkpoint: async () => {
        sending ||= (await files()).state === 'sending'
        assert.deepEqual(await needing(), nobody)
      },
    })
    assert.isTrue(sending)
    await assertNobody({ state: 'ended', ended: 'done', unattached: [] })
  })
})

describe('a stock note, on every page', () => {
  const CLAIMED = 'original_contribution_already_approved'

  /** A lot with a note, whose stock is made unless a test says otherwise. */
  async function noted(t: TestContext) {
    const batch = await releasedBatch(t)
    const notes = { mode: 'set', value: 'Bent lead' }
    const base = { notes: { mode: 'inherit' } }
    await batch.accepted({ kind: 'lot', id: batch.a, stock: { notes, base } })
    const { fake } = batch.fixture
    const page = pages(batch.fixture, batch.batchId, batch.a)
    const note = async (runId: string) =>
      (await page.effects(runId)).find(({ kind }) => kind === 'stock_note')!

    /** The item was made, so its lot stays with this round and nothing says it can go again. */
    const assertOver = async (runId: string, expected: Partial<SupportedEffectResultDto>) => {
      // The lot's photo may still be unsent, and is resumed.
      await finishRound(batch.fixture.db.pool, batch, runId)
      const shown = await note(runId)
      assert.deepInclude(shown, expected)
      assert.notProperty(shown, 'may_prepare_again')
      assert.notProperty(shown, 'prepared_again')
      assert.strictEqual((await page.lot()).last_round!.live, true)
      assert.strictEqual((await batch.review()).value.code, CLAIMED)
      assert.lengthOf(await fake.items(), 1)
    }
    return { ...batch, page, note, assertOver }
  }

  test('one found gone from a finished round asks on every page, not only its batch’s', async (t) => {
    const batch = await noted(t)
    const { fixture, fake, round, page, note, recover, apply } = batch
    const { runId } = await round()
    await finishRound(fixture.db.pool, batch, runId)
    assert.deepEqual(await page.needing(), { failed: 0, uncertain: 0, listed: [], header: [] })
    assert.isEmpty(await page.elsewhere())

    const made = await note(runId)
    await fake.deleteNote(made.remote_pks[0]!)
    await apply(runId, { recoveryIds: [await recover(runId, made.operation_key, 'verify_effect')] })
    assert.strictEqual((await page.run(runId)).state, 'settled_complete')
    assert.deepEqual((await page.needing()).header, [runId])
    assert.deepEqual(await page.elsewhere(), [[runId, 'recover']])
  })

  test('one never sent keeps the header’s Inventory unfinished, also once its recovery is queued', async (t) => {
    const batch = await noted(t)
    const { fixture, page, note } = batch
    const { pool } = fixture.db
    const runId = await batch.approved(await batch.prepared([batch.a]))
    const made = async (kind: string) =>
      (await batch.states(runId)).some((s) => s.kind === kind && s.certainty === 'confirmed')
    // The runner stops at the first read or write after the item has its barcode.
    const stops = async () => {
      if (await made('link_stock_barcode')) {
        throw new Error('stopped')
      }
    }
    await batch.apply(runId, { checkpoint: stops }).catch(async (error: Error) => {
      assert.strictEqual(error.message, 'stopped')
      await settleRun(pool, await loadRun(pool, runId))
    })
    assert.isTrue(await made('create_stock'))
    assert.deepInclude(await note(runId), { certainty: 'none', recovery_action: 'resume_effect' })
    assert.strictEqual(await page.inventory(), 'mixed')

    await chooseEffect(fixture, runId, await note(runId))
    assert.strictEqual((await page.run(runId)).dispatch_state, 'queued')
    assert.strictEqual(await page.inventory(), 'mixed')
  })

  test('one InvenTree refused isn’t prepared again, since its item was made', async (t) => {
    const { fake, round, page, assertOver } = await noted(t)
    await fake.fault('reject_stock_note')
    const { runId } = await round()
    await fake.fault('none')

    assert.strictEqual((await page.lot()).last_round!.outcome, 'made')
    assert.strictEqual((await page.needing()).failed, 1)
    // Its stock is there, but not all the round was to add.
    assert.strictEqual(await page.inventory(), 'mixed')
    await assertOver(runId, { certainty: 'none', rejected: true, refused_fields: ['content'] })
    assert.isEmpty(await fake.notes())
  })

  test('the Batches page asks for an earlier round’s refused one after a later round completed', async (t) => {
    const batch = await noted(t)
    const { fixture, fake, round, page, note } = batch
    await fake.fault('reject_stock_note')
    const first = await round()
    await fake.fault('none')
    await finishRound(fixture.db.pool, batch, first.runId)
    const second = await round([batch.b])
    await finishRound(fixture.db.pool, batch, second.runId)

    const asking = await page.inbox()
    assert.strictEqual(asking.approved, asking.lots)
    assert.deepInclude(asking.latest_round, { run_id: second.runId, state: 'settled_complete' })
    assert.strictEqual(asking.round_need, 'not_made')
    assert.deepEqual((await page.needing()).header, [first.runId])

    const { revision } = await page.run(first.runId)
    const { operation_key: key } = await note(first.runId)
    const answered = await fixture.http(`/runs/${first.runId}/hand-record`, {
      expected_run_revision: revision,
      effect_key: key,
      answer: 'done',
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.notProperty(await page.inbox(), 'round_need')
  })

  test('one whose reply was lost ends by each answer, and is never sent again', async (t) => {
    for (const answer of ['named', 'kept', 'not_made'] as const) {
      const batch = await noted(t)
      const { fake, note, page, assertOver } = batch
      await fake.fault('stock_note_lost')
      const { runId } = await batch.round()
      await fake.fault('none')
      const lost = await note(runId)
      assert.deepInclude(lost, { certainty: 'unknown', remote_pks: [] })
      assert.exists(lost.effect_answers?.lost)
      assert.strictEqual(await page.inventory(), 'mixed')
      const [stored] = await fake.notes()
      const remotePk = String(stored!.pk)
      const give = (given: Parameters<typeof answerEffect>[3]) =>
        answerEffect(batch, runId, lost.operation_key, given)

      if (answer === 'not_made') {
        await fake.deleteNote(remotePk)
        await give({ kind: 'settle_not_made', shownPks: [] })
        await assertOver(runId, { certainty: 'none', conflict: 'create_not_made' })
      } else if (answer === 'named') {
        await give({ kind: 'name_record', remotePk })
        await assertOver(runId, { certainty: 'confirmed', remote_pks: [remotePk] })
      } else {
        await fake.editNote(remotePk, '<p>theirs</p>')
        await give({ kind: 'name_record', remotePk })
        await give({ kind: 'keep_as_found', remotePk })
        await assertOver(runId, { certainty: 'none', conflict: 'record_kept_as_found' })
      }
      // What the operator kept is their answer. A note that was never made can still go in by hand.
      const asks = answer === 'not_made' ? 1 : 0
      const { failed, listed, header } = await page.needing()
      assert.deepEqual([failed, listed.length, header.length], [asks, asks, asks])
      assert.lengthOf(await fake.notes(), answer === 'not_made' ? 0 : 1)
    }
  })

  test('one whose stock was refused goes with it in the next round', async (t) => {
    const { fake, price, round, page, note } = await noted(t)
    await price(REFUSED_PRICE)
    const first = await round()
    assert.deepInclude(await note(first.runId), {
      certainty: 'none',
      not_sent_because: 'not_made',
      may_prepare_again: true,
    })

    await price(TAKEN_PRICE)
    const { runId } = await round()

    const two = { round_number: '2', run_id: runId }
    assert.deepInclude(await note(first.runId), { prepared_again: two })
    assert.strictEqual((await note(runId)).certainty, 'confirmed')
    assert.lengthOf(await fake.notes(), 1)
    assert.deepEqual(await page.needing(), { failed: 0, uncertain: 0, listed: [], header: [] })
  })

  test('one whose item was deleted first is never sent, and nor is its lot', async (t) => {
    const batch = await noted(t)
    const { fake, note } = batch
    let deleted = false
    const checkpoint = async (phase: string) => {
      const [item] = await fake.items()
      const [run] = (await batch.fixture.db.pool.query('SELECT id FROM executor_run')).rows
      const states = await batch.states(run.id)
      const linked = states.find(({ kind }) => kind === 'link_stock_barcode')
      if (phase === 'before_authorize' && item && linked?.certainty === 'confirmed' && !deleted) {
        deleted = true
        await fake.deleteItem(item.pk)
      }
    }
    const { runId } = await batch.round(undefined, { checkpoint })
    await finishRound(batch.fixture.db.pool, batch, runId)

    const shown = await note(runId)
    assert.deepInclude(shown, { certainty: 'none', target_deleted: true })
    assert.notProperty(shown, 'deleted_need')
    assert.notProperty(shown, 'may_prepare_again')
    assert.strictEqual((await batch.review()).value.code, CLAIMED)
    assert.isEmpty(await fake.notes())
  })

  test('one on a new location that lost its parent can go again with its lot', async (t) => {
    const batch = await noted(t)
    await batch.inNewLocation('43')
    const runId = await batch.approved(await batch.prepared())
    await batch.fake.deleteOwnRecord('location', '43')
    await batch.apply(runId)

    assert.isTrue((await batch.note(runId)).may_prepare_again)
  })
})
