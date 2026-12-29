import { assert, describe, test, type TestContext } from 'vitest'
import {
  LOT_PROMISES,
  type LotPromise,
  type ManualRunDto,
  type OperatorReviewDto,
} from '@invimport/contracts'
import { answerEffect, answerUnknowns } from '#test/support/create-answers.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { finishRound, loseSend, loseSends } from '#test/support/losing-rounds.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { releasedCatalogue } from '#test/support/released-catalogue.ts'
import { REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import { confirmImages, crops } from '#test/support/stage-images.ts'
import { besidePart } from '#test/support/stage-preparation.ts'
import { snapshotOf, observe } from '#test/support/batch-routes.ts'

useSystemClock()

const { maker, supplier, power } = PART_144
const CLAIMED = 'original_contribution_already_approved'

type Batch = Awaited<ReturnType<typeof releasedBatch>>

const complete = async ({ round }: Pick<Batch, 'round'>, lots?: string[]) => {
  const { result } = await round(lots)
  assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
}

/** A round whose sends of these kinds never reached InvenTree, as the operator then says. */
async function lostRound(
  batch: Pick<Batch, 'fixture' | 'approved' | 'prepared' | 'apply' | 'recover' | 'states'>,
  kind: string,
  lots?: string[],
) {
  const runId = await batch.approved(await batch.prepared(lots))
  return loseSends(batch.fixture.db.pool, batch, runId, (sent) => sent === kind)
}

/** The step of `kind` in a round, once `meanwhile` happened between its approval and its sends. */
async function stoppedBy(batch: Batch, kind: string, meanwhile: () => Promise<unknown>) {
  await batch.price(REFUSED_PRICE)
  const runId = await batch.approved(await batch.prepared())
  await meanwhile()
  await batch.apply(runId)
  await batch.price(TAKEN_PRICE)
  return { runId, step: (await batch.states(runId)).find((state) => state.kind === kind)! }
}

async function lastRound({ fixture, batchId }: Batch, lotId: string) {
  const { value } = await fixture.http(`/batches/${batchId}/operator-review`)
  return (value as OperatorReviewDto).lots.find(({ lot_id: id }) => id === lotId)!.last_round!
}

/** One lot whose stock InvenTree stored only after the operator said nothing was made. */
async function wronglyDisowned(t: TestContext) {
  const batch = await releasedBatch(t)
  const { fake, fixture } = batch
  await fake.fault('drop_response')
  const { runId } = await batch.round()
  await fake.fault('none')
  const { rows } = await fixture.db.pool.query(
    `SELECT i.pk::text, i.part, i.location, i.quantity, d.fields
     FROM fake_stock i LEFT JOIN fake_stock_detail d ON d.item = i.pk`,
  )
  const [{ pk, fields, ...item }] = rows
  await fake.deleteItem(pk)
  await answerUnknowns(batch, runId)
  await finishRound(fixture.db.pool, batch, runId)
  const landed = await fake.addItem(item)
  await fixture.db.pool.query(
    `INSERT INTO fake_stock_detail (item, fields) VALUES ($1, $2)
     ON CONFLICT (item) DO UPDATE SET fields = excluded.fields`,
    [landed, fields ?? {}],
  )
  const second = await batch.round()
  assert.strictEqual(
    second.states.find(({ kind }) => kind === 'create_stock')!.conflict,
    'earlier_stock_found',
  )
  assert.lengthOf(await batch.fake.items(), 1)
  return batch
}

/** Puts the new Part in a category InvenTree has, with none of the values the draft gave it. */
async function inCategory(
  { fixture, capture, edit }: Awaited<ReturnType<typeof releasedCatalogue>>,
  pk: string,
) {
  const observed = await fixture.http(`/batches/${capture.batch.id}/observations`, {
    model: 'category',
    pk,
  })
  const { id: observation_id, target_context_id } = observed.value
  const spec = {
    name: 'NMC27C256',
    category: { observation_id, target_context_id, model: 'category', pk },
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: [],
  }
  await capture.edit({
    kind: 'part',
    id: capture.partId,
    choice: { mode: 'create', spec },
  } as Parameters<typeof edit>[0] as never)
}

type Case = (t: TestContext) => Promise<void>

/** A promise made in more than one state has a case for each. */
const CASES: Record<LotPromise, Case | Record<string, Case>> = {
  async corrected(t) {
    const batch = await releasedBatch(t)
    await batch.price(REFUSED_PRICE)
    const { states } = await batch.round()
    assert.isTrue(states.find(({ kind }) => kind === 'create_stock')!.rejected)

    await batch.price(TAKEN_PRICE)

    await complete(batch)
    assert.lengthOf(await batch.fake.items(), 1)
  },

  async correct_if_needed(t) {
    const batch = await releasedBatch(t)
    await lostRound(batch, 'create_stock')

    await complete(batch)
    assert.lengthOf(await batch.fake.items(), 1)
  },

  another_chosen: {
    async 'the company of a supplier part'(t) {
      const batch = await releasedBatch(t)
      const { accepted, companyPart, company, fake, prepared, approved } = batch
      const first = { company: await company(supplier), number: 'SKU-1' }
      await accepted(companyPart('supplier', first))
      await batch.price(REFUSED_PRICE)
      const runId = await approved(await prepared())
      await fake.setCompanyRoles(String(supplier.pk), { manufacturer: false, supplier: false })
      await batch.apply(runId)
      const states = await batch.states(runId)
      assert.strictEqual(
        states.find(({ kind }) => kind === 'add_supplier_part')!.conflict,
        'company_role_missing',
      )

      await fake.setCompanyRoles(String(maker.pk), { manufacturer: true, supplier: true })
      const other = { company: await company(maker), number: 'SKU-2' }
      await accepted(companyPart('supplier', other, { base: first }))
      await batch.price(TAKEN_PRICE)

      assert.include(await batch.planned(), 'add_supplier_part')
      await complete(batch)
    },
    async 'the location a lot goes in'(t) {
      const batch = await releasedBatch(t)
      const runId = await batch.approved(await batch.prepared())
      await batch.fake.deleteOwnRecord('location', '43')
      await batch.apply(runId)
      const states = await batch.states(runId)
      assert.isTrue(states.find(({ kind }) => kind === 'create_stock')!.targetDeleted)

      const value = await observe(batch.fixture, batch.batchId, 'location', '48')
      await batch.accepted({ kind: 'lot', id: batch.a, location: { mode: 'set', value } })

      assert.include(await batch.planned(), 'link_stock_barcode')
      await complete(batch)
    },
    async 'the location a new one is in'(t) {
      const batch = await releasedBatch(t)
      await batch.inNewLocation('43')
      const runId = await batch.approved(await batch.prepared())
      await batch.fake.deleteOwnRecord('location', '43')
      await batch.apply(runId)
      const states = await batch.states(runId)
      assert.isTrue(states.find(({ kind }) => kind === 'create_location')!.targetDeleted)

      await batch.inNewLocation('48')

      assert.includeMembers(await batch.planned(), ['create_location', 'link_stock_barcode'])
      await complete(batch)
    },
    async 'the category a new Part’s new one is in'(t) {
      const batch = await releasedCatalogue(t)
      const { fake } = batch
      const runId = await batch.approved(await batch.prepared())
      await fake.deleteCatalogue('category', '81')
      await batch.apply(runId)
      const states = await batch.states(runId)
      assert.isTrue(states.find(({ kind }) => kind === 'create_stock')!.targetDeleted)

      await fake.seedMatch({ categories: [{ pk: 82, name: 'Chips' }] })
      await inCategory(batch, '82')

      await complete(batch)
    },
  },

  deleted_replaced: {
    async 'the parameter template of a filled value'(t) {
      const batch = await releasedBatch(t, { option: 'fill_gaps_1' })
      const fill = (value: string | null, base: string | null) => ({
        ...batch.valueChange({ pk: 1, template: power, data: 'x' }, value, { base }),
        expected: undefined,
      })
      await batch.accepted(fill('0.1 W', null))
      const { runId, step } = await stoppedBy(batch, 'parameter_fill', () =>
        batch.fake.deleteCatalogue('template', String(power)),
      )
      assert.isTrue(step.targetDeleted)
      await finishRound(batch.fixture.db.pool, batch, runId)
      assert.deepEqual(await batch.codes(), ['parameter_fill_no_longer_missing'])

      await batch.accepted(fill(null, '0.1 W'))

      await complete(batch)
    },
    async 'the company of the manufacturer part a supplier part names'(t) {
      const batch = await releasedBatch(t)
      const made = { company: await batch.company(maker), number: 'MPN-1' }
      const sold = { company: await batch.company(supplier), number: 'SKU-1' }
      await batch.accepted(batch.companyPart('manufacturer', made))
      await batch.accepted(batch.companyPart('supplier', sold))
      const { runId, step } = await stoppedBy(batch, 'add_supplier_part', () =>
        batch.fake.deleteCatalogue('company', String(maker.pk)),
      )
      assert.isTrue(step.targetDeleted)
      await finishRound(batch.fixture.db.pool, batch, runId)
      const { value } = await batch.fixture.http(`/runs/${runId}`)
      const effects = (value as ManualRunDto).supported_effects!
      const needed = effects.find(({ kind }) => kind === 'add_manufacturer_part')!
      const waiting = effects.find(({ kind }) => kind === 'add_supplier_part')!
      assert.strictEqual(waiting.deleted_need, needed.operation_key)
      assert.isNotEmpty(await batch.codes())

      await batch.accepted(batch.companyPart('manufacturer', null, { base: made }))

      const planned = await batch.planned()
      assert.include(planned, 'add_supplier_part')
      assert.notInclude(planned, 'add_manufacturer_part')
      await complete(batch)
    },
    async 'the Part'(t) {
      const batch = await releasedBatch(t)
      const choice = { company: await batch.company(supplier), number: 'SKU-1' }
      await batch.accepted(batch.companyPart('supplier', choice))
      const { step } = await stoppedBy(batch, 'add_supplier_part', () =>
        batch.fake.deletePart('144'),
      )
      assert.isTrue(step.targetDeleted)
      assert.include(await batch.codes(), 'match_target_not_found')

      await batch.fake.seedMatch(besidePart('/media/part_images/reel.png'))
      const { status } = await batch.fixture.http(`/batches/${batch.batchId}/match/checks`, {
        lot_ids: [batch.a],
      })
      assert.strictEqual(status, 202)
      await batch.decide(batch.a)
      const again = { part_pk: '145' }
      await batch.accepted(batch.companyPart('supplier', choice, again))

      assert.include(await batch.planned(), 'add_supplier_part')
      await complete(batch)
    },
  },

  async said_not_made(t) {
    const batch = await releasedBatch(t)
    const choice = { company: await batch.company(supplier), number: 'SKU-1' }
    await batch.accepted(batch.companyPart('supplier', choice))
    await batch.price(REFUSED_PRICE)
    const states = await lostRound(batch, 'add_supplier_part')
    assert.strictEqual(
      states.find(({ kind }) => kind === 'add_supplier_part')!.conflict,
      'create_not_made',
    )
    await batch.price(TAKEN_PRICE)

    assert.include(await batch.planned(), 'add_supplier_part')
    await complete(batch)
  },

  async barcode_freed(t) {
    const batch = await releasedBatch(t)
    await batch.fake.fault('key_taken')
    const { states } = await batch.round()
    await batch.fake.fault('none')
    const stock = states.find(({ kind }) => kind === 'create_stock')!
    assert.strictEqual(stock.conflict, 'attribution_key_taken')
    const again = await batch.round()
    assert.strictEqual(again.result.state, 'settled_incomplete')
    const held = await batch.made()

    await batch.fake.keyItem(stock.keyOwner!, 'ANOTHER-LABEL')

    await complete(batch)
    assert.strictEqual(await batch.made(), held + 1)
  },

  async added_as_new(t) {
    const batch = await wronglyDisowned(t)
    const { accepted, batchId, fixture, a } = batch
    const { lots } = await snapshotOf(fixture, batchId)
    const lot = lots.find(({ id }) => id === a)!
    await accepted({ kind: 'lot_exclusion', lot_id: a, reason: 'Added as a new lot' })
    await accepted({
      kind: 'add_lot',
      label: 'Packet C',
      note: '3 counted.',
      part_subject_id: lot.part_subject_id,
    })
    const added = (await snapshotOf(fixture, batchId)).lots.find(
      ({ label }) => label === 'Packet C',
    )!
    await accepted({ kind: 'lot', id: added.id, quantity: { mode: 'set', value: '3' } })
    await batch.decide(added.id)
    const images = await crops(fixture, batchId, added.id, 1)
    await confirmImages(fixture, batchId, added.id, null, images)

    await complete(batch, [added.id])

    assert.lengthOf(await batch.fake.items(), 2)
  },

  async looked_for(t) {
    await wronglyDisowned(t)
  },

  async needed_decided(t) {
    const batch = await releasedCatalogue(t)
    const { fake, codes } = batch
    await fake.fault('category_create_lost')
    const { runId, states } = await batch.round()
    await fake.fault('none')
    const { operationKey: key } = states.find(({ kind }) => kind === 'create_category')!
    const [pk] = await batch.made('category')
    await fake.renameCatalogue('category', pk!, 'Memories')
    await answerEffect(batch, runId, key, { kind: 'name_record', remotePk: pk! })
    await answerEffect(batch, runId, key, { kind: 'keep_as_found', remotePk: pk! })
    await finishRound(batch.fixture.db.pool, batch, runId)
    assert.deepEqual([...new Set(await codes())], ['prior_record_unconfirmed'])

    await inCategory(batch, '81')

    await complete(batch)
  },

  async needed_made(t) {
    const batch = await releasedCatalogue(t)
    const states = await lostRound(batch, 'create_part')
    assert.strictEqual(states.find(({ kind }) => kind === 'create_stock')!.ruledOutBy, 'not_made')

    await complete(batch)
    assert.lengthOf(await batch.fake.items(), 1)
  },

  async round_finished(t) {
    const batch = await releasedBatch(t)
    const { fixture, batchId } = batch
    const { pool } = fixture.db
    const { operations } = await batch.plan(await batch.prepared([batch.a, batch.b]))
    const [a, b] = operations.map(({ operationKey }) => operationKey) as [string, string]
    await batch.price(REFUSED_PRICE, a)
    const runId = await batch.approved(await batch.prepared([a, b]))
    await loseSend(pool, batch, runId, ({ operationKey }) => operationKey === b)
    await batch.price(TAKEN_PRICE, a)
    const waiting = await lastRound(batch, a)
    assert.deepInclude(waiting, { outcome: 'not_made', live: true })
    const { revision } = await snapshotOf(fixture, batchId)
    const scope = { expected_batch_revision: revision, selected_lot_ids: [a] }
    assert.isAtLeast((await fixture.http(`/batches/${batchId}/reviews`, scope)).status, 400)

    await finishRound(pool, batch, runId)

    assert.isFalse((await lastRound(batch, a)).live)
    await complete(batch, [a])
  },

  async lot_included(t) {
    const batch = await releasedBatch(t)
    const { a, accepted, fixture, batchId } = batch
    await lostRound(batch, 'create_stock')
    const exclusion = (reason: string | null) =>
      accepted({ kind: 'lot_exclusion', lot_id: a, reason })
    await exclusion('Damaged leads')
    const { revision } = await snapshotOf(fixture, batchId)
    const scope = { expected_batch_revision: revision, selected_lot_ids: [a] }
    assert.isAtLeast((await fixture.http(`/batches/${batchId}/reviews`, scope)).status, 400)

    await exclusion(null)

    await complete(batch)
  },

  async never_again(t) {
    const batch = await releasedBatch(t)
    await complete(batch)
    const [item] = await batch.fake.items()

    await batch.fake.deleteItem(item!.pk)

    assert.strictEqual((await batch.review()).value.code, CLAIMED)
    assert.isEmpty(await batch.fake.items())
  },
}

describe('what the pages promise of a lot’s next round', () => {
  for (const [key, promise] of Object.entries(LOT_PROMISES)) {
    const kept = CASES[key as LotPromise]
    if (typeof kept === 'function') {
      test(promise, kept)
      continue
    }
    for (const [state, each] of Object.entries(kept)) {
      test(`${promise}: ${state}`, each)
    }
  }
})
