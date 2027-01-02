import { assert, describe, test, type TestContext } from 'vitest'
import type { CaptureEditDto, CaptureSnapshotDto, ManualRunDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerUnknowns } from '#test/support/create-answers.ts'
import { loseSends } from '#test/support/losing-rounds.ts'
import { BATCHES } from '#test/support/every-kind-batches.ts'
import { readRun } from '#test/support/manual-dispatch.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { approveOf, importRounds, REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'

import { selectDatasheet } from '#test/support/stage-preparation.ts'
import { seedOriginal, seedPages } from '#test/support/stage-images.ts'
import { snapshotOf, prepare, prepared } from '#test/support/batch-routes.ts'
import type { ManualFixture } from '#test/support/manual.ts'

useSystemClock()

const DATASHEETS = ['Datasheet', 'Datasheet (full document)']

/** What InvenTree has on manufacturer parts, and what a run's page says of the steps for it. */
function onMakers(fixture: ManualFixture) {
  const { pool } = fixture.db
  return {
    files: async () => {
      const { rows } = await pool.query<{ comment: string }>(
        "SELECT comment FROM fake_attachment WHERE model_type = 'manufacturerpart' AND bytes IS NOT NULL ORDER BY pk",
      )
      return rows.map(({ comment }) => comment)
    },
    /** Someone deletes them in InvenTree. */
    clear: () =>
      pool.query(
        "DELETE FROM fake_attachment WHERE model_type = 'manufacturerpart' AND bytes IS NOT NULL",
      ),
    again: async (runId: string) => {
      const { status, value } = await fixture.http(`/runs/${runId}`)
      assert.strictEqual(status, 200, JSON.stringify(value))
      return (value as ManualRunDto)
        .supported_effects!.filter(({ kind }) => kind === 'manufacturer_datasheet')
        .map((effect) => ({
          may: Boolean(effect.may_prepare_again),
          prepared: effect.prepared_again?.round_number,
        }))
    },
  }
}

/** A lot that gives the existing Part's new manufacturer part pages of a book, in rounds refused its stock. */
async function makerBatch(t: TestContext) {
  const batch = await releasedBatch(t)
  const { fixture, batchId, a, accepted, companyPart, company, plan, apply, recover } = batch
  const pages = await seedPages(
    fixture,
    batchId,
    await seedOriginal(fixture, batchId, 'application/pdf'),
  )
  const select = (choice: typeof pages | 'unset') => selectDatasheet(fixture, batchId, a, choice)
  await select(pages)
  const yageo = { company: await company(PART_144.maker), number: 'MPN-1' }
  const choose = (lotId: string) => accepted(companyPart('manufacturer', yageo, { lot_id: lotId }))
  await batch.price(REFUSED_PRICE)
  return {
    ...batch,
    ...onMakers(fixture),
    choose,
    /** Chooses the pages for the Part both lots are of, or no file. */
    choosePages: (chosen: boolean) => select(chosen ? pages : 'unset'),
    /** Sends the stock that a lost upload held back, which InvenTree refuses. */
    refuseStock: async (runId: string) =>
      apply(runId, { recoveryIds: [await recover(runId, a, 'resume_effect')] }),
    /** The datasheets the lot's next round would send, which nothing may block. */
    next: async () => (await plan(await batch.prepared())).manufacturerDatasheets!.length,
  }
}

/** A lot of a new Part with a manufacturer part and a datasheet, in rounds refused its stock. */
async function newPartBatch(t: TestContext) {
  const { fixture, batchId, lotId } = await BATCHES.created(t)
  const edit = async (changeOf: (current: CaptureSnapshotDto) => CaptureEditDto['change']) => {
    const current = (await snapshotOf(fixture, batchId)) as CaptureSnapshotDto
    const { status, value } = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: current.revision,
      change: changeOf(current),
    })
    assert.strictEqual(status, 200, JSON.stringify(value))
  }
  const price = (to: typeof REFUSED_PRICE | typeof TAKEN_PRICE) =>
    edit((current) => {
      const held = current.stock.lots.find((lot) => lot.lot_id === lotId)?.price
      const base = { price: held ?? { mode: 'inherit' as const } }
      return { kind: 'lot', id: lotId, stock: { price: to, base } }
    })
  await price(REFUSED_PRICE)
  const rounds = importRounds(fixture, {
    prepared: () => prepared(fixture, batchId, [lotId]),
    approve: approveOf(fixture),
  })
  return {
    ...rounds,
    ...onMakers(fixture),
    fixture,
    batchId,
    lotId,
    price,
    exclude: (reason: string | null) =>
      edit(() => ({ kind: 'lot_exclusion', lot_id: lotId, reason })),
    refuseStock: async (runId: string) =>
      rounds.apply(runId, { recoveryIds: [await rounds.recover(runId, lotId, 'resume_effect')] }),
    /** The files on the new Part. */
    uploads: async () => {
      const { rows } = await fixture.db.pool.query<{ comment: string }>(
        "SELECT comment FROM fake_attachment WHERE model_type = 'part' AND bytes IS NOT NULL ORDER BY pk",
      )
      return rows.map(({ comment }) => comment)
    },
  }
}

const steps = <T extends { kind: string }>(states: T[]) =>
  states.filter(({ kind }) => kind === 'manufacturer_datasheet')

describe('a manufacturer part’s datasheet after an earlier round', () => {
  test('one attached isn’t sent again, whether or not InvenTree still has it', async (t) => {
    const { a, again, choose, clear, files, next, price, round } = await makerBatch(t)
    await choose(a)
    const { runId, states } = await round()
    assert.deepEqual(
      steps(states).map(({ certainty }) => certainty),
      ['confirmed', 'confirmed'],
    )
    assert.deepEqual(await again(runId), Array(2).fill({ may: false, prepared: undefined }))
    await price(TAKEN_PRICE)

    assert.strictEqual(await next(), 0)
    await clear()
    assert.strictEqual(await next(), 0)

    assert.strictEqual((await round()).result.state, 'settled_complete')
    assert.isEmpty(await files())
  })

  test('one refused is sent by the next round, with its book', async (t) => {
    const { a, again, choose, files, price, refuseStock, round, saidNotMade } = await makerBatch(t)
    await choose(a)
    const { runId } = await saidNotMade('attachment_refused_manufacturerpart')
    await refuseStock(runId)
    assert.isEmpty(await files())
    assert.deepEqual(await again(runId), Array(2).fill({ may: true, prepared: undefined }))
    await price(TAKEN_PRICE)

    assert.strictEqual((await round()).result.state, 'settled_complete')

    assert.deepEqual(await files(), DATASHEETS)
    assert.deepEqual(await again(runId), Array(2).fill({ may: false, prepared: '2' }))
  })

  test('one that failed twice was prepared again, though InvenTree had its part by then', async (t) => {
    const batch = await makerBatch(t)
    const { a, again, approved, choose, fixture } = batch
    await choose(a)
    const losing = async () => {
      const runId = await approved(await batch.prepared())
      await loseSends(fixture.db.pool, batch, runId, (kind) => kind === 'manufacturer_datasheet')
      return runId
    }
    // The second round names the part by its number, so its steps have other keys.
    const first = await losing()
    const second = await losing()
    assert.deepEqual(await again(first), Array(2).fill({ may: false, prepared: '2' }))
    assert.deepEqual(await again(second), Array(2).fill({ may: true, prepared: undefined }))
  })

  test('one said not made that had landed isn’t sent beside itself', async (t) => {
    const { a, choose, files, next, price, refuseStock, saidNotMade } = await makerBatch(t)
    await choose(a)
    const { runId } = await saidNotMade('attachment_drop_manufacturerpart')
    await refuseStock(runId)
    assert.deepEqual(await files(), ['Datasheet'])
    await price(TAKEN_PRICE)

    assert.strictEqual(await next(), 0)
  })

  test('one left out for another datasheet blocks nothing, and is sent once that is gone', async (t) => {
    const batch = await makerBatch(t)
    const { a, b, approved, choose, files, next, price, round, states } = batch
    await batch.choosePages(false)
    await choose(b)
    const first = await round([b])
    const maker = first.states.find(({ kind }) => kind === 'add_manufacturer_part')!.remotePks[0]!
    await batch.choosePages(true)
    await batch.decide(a)
    await choose(a)
    const runId = await approved(await batch.prepared())
    const model = { model_type: 'manufacturerpart', model_id: Number(maker) }
    const attachment = `/media/attachments/manufacturerpart/${maker}/theirs.pdf`
    await batch.fake.seedMatch({
      attachments: [{ ...model, pk: 6601, attachment, comment: 'Datasheet' }],
    })
    await batch.apply(runId)
    assert.deepEqual(
      steps(await states(runId)).map(({ conflict, ruledOutBy }) => [conflict, ruledOutBy]),
      [
        ['datasheet_present', null],
        [null, 'not_made'],
      ],
    )
    await price(TAKEN_PRICE)
    assert.strictEqual(await next(), 0)

    await batch.fixture.db.pool.query('DELETE FROM fake_attachment WHERE pk = 6601')

    assert.strictEqual((await round()).result.state, 'settled_complete')
    assert.deepEqual(await files(), DATASHEETS)
  })

  test('a new Part made without one gets no more from the app, and holds up nothing', async (t) => {
    const {
      again,
      batchId,
      files,
      fixture,
      lotId,
      price,
      refuseStock,
      round,
      saidNotMade,
      uploads,
    } = await newPartBatch(t)
    const { runId } = await saidNotMade('attachment_refused_manufacturerpart')
    await refuseStock(runId)
    assert.deepEqual(await uploads(), ['Datasheet'])
    assert.deepEqual(await again(runId), [{ may: false, prepared: undefined }])
    await price(TAKEN_PRICE)

    const next = await prepare(fixture, batchId, [lotId])
    assert.strictEqual(next.status, 'prepared', JSON.stringify(next))
    assert.strictEqual((await round()).result.state, 'settled_complete')

    assert.isEmpty(await files())
    assert.deepEqual(await uploads(), ['Datasheet'])
  })
  test('a book refused for a new Part goes beside its pages in the next round', async (t) => {
    const batch = await newPartBatch(t)
    const { approved, apply, batchId, exclude, fixture, lotId, price } = batch
    const { refuseStock, round, uploads } = batch
    const book = await seedOriginal(fixture, batchId, 'application/pdf')
    await selectDatasheet(fixture, batchId, lotId, await seedPages(fixture, batchId, book))
    const runId = await approved(await prepared(fixture, batchId, [lotId]))
    await apply(runId, {
      checkpoint: async () => {
        if ((await uploads()).length === 1) {
          await fixture.fake.fault('attachment_refused_part')
        }
      },
    })
    await fixture.fake.fault('none')
    await answerUnknowns(batch, runId)
    await refuseStock(runId)
    assert.deepEqual(await uploads(), ['Datasheet'])
    // The Part is there without its book, whatever becomes of the lot.
    await exclude('Counted twice')
    const { supported_effects: effects } = await readRun(fixture, runId)
    const [missing] = effects!.filter(({ conflict }) => conflict === 'create_not_made')
    assert.strictEqual(missing!.kind, 'part_attachment')
    assert.notProperty(missing, 'needs_nobody')
    assert.isTrue(effects!.find(({ kind }) => kind === 'create_stock')!.needs_nobody)
    await exclude(null)
    await price(TAKEN_PRICE)

    assert.strictEqual((await round()).result.state, 'settled_complete')

    assert.deepEqual(await uploads(), DATASHEETS)
  })
})
