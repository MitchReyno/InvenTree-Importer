import { assert, describe, test, type TestContext } from 'vitest'
import { FILE_PROMISES, type CaptureSnapshotDto, type FilePromise } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { BATCHES } from '#test/support/every-kind-batches.ts'
import { finishRound } from '#test/support/losing-rounds.ts'
import { approveOf, importRounds, REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import { seedOriginal } from '#test/support/stage-images.ts'
import {
  blockedCodes,
  plan,
  prepared,
  selectDatasheet,
  snapshot,
} from '#test/support/stage-preparation.ts'

useSystemClock()

const DATASHEET = {
  pk: 6601,
  attachment: '/media/attachments/theirs.pdf',
  comment: 'Datasheet',
}

/** A lot that gives an existing Part an image and a datasheet, in rounds refused its stock. */
async function fileBatch(t: TestContext) {
  const { fixture, batchId, lotId } = await BATCHES.existing(t, 'fifth')
  const { pool } = fixture.db
  const price = async (to: typeof REFUSED_PRICE | typeof TAKEN_PRICE) => {
    const current = (await snapshot(fixture, batchId)) as CaptureSnapshotDto
    const held = current.stock?.lots.find((lot) => lot.lot_id === lotId)?.price
    const base = { price: held ?? { mode: 'inherit' } }
    const { status, value } = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: current.revision,
      change: { kind: 'lot', id: lotId, stock: { price: to, base } },
    })
    assert.strictEqual(status, 200, JSON.stringify(value))
  }
  const next = () => prepared(fixture, batchId, [lotId])
  const rounds = importRounds(fixture, { prepared: next, approve: approveOf(fixture) })

  /** A round refused its stock; `during` runs before each request. */
  const released = async (during?: (phase: string, runId: string) => Promise<unknown>) => {
    await price(REFUSED_PRICE)
    const runId = await rounds.approved(await next())
    await rounds.apply(runId, { checkpoint: async (phase) => void (await during?.(phase, runId)) })
    await price(TAKEN_PRICE)
    const states = await rounds.states(runId)
    return (kind: (typeof states)[number]['kind']) => states.find((state) => state.kind === kind)!
  }
  return {
    ...rounds,
    fixture,
    fake: fixture.fake,
    price,
    released,
    next,
    codes: () => blockedCodes(fixture, batchId, [lotId]),
    planned: async () => (await plan(fixture, await next())).effects.map(({ kind }) => kind),
    setImage: (image: string | null) =>
      pool.query('UPDATE fake_match_part SET image = $1 WHERE pk = 144', [image]),
    seedDatasheet: (model_type: string, model_id: number) =>
      fixture.fake.seedMatch({ attachments: [{ ...DATASHEET, model_type, model_id }] }),
    removeDatasheet: () =>
      pool.query('DELETE FROM fake_match_attachment WHERE pk = $1', [DATASHEET.pk]),
    clearPdf: () => selectDatasheet(fixture, batchId, lotId, 'unset'),
    anotherPdf: async () =>
      selectDatasheet(
        fixture,
        batchId,
        lotId,
        await seedOriginal(fixture, batchId, 'application/pdf'),
      ),
  }
}

/** Does something once, the first time it is asked. */
function once(work: () => Promise<unknown>) {
  let done = false
  return async () => {
    if (!done) {
      done = true
      await work()
    }
  }
}

const CASES: Record<FilePromise, (t: TestContext) => Promise<void>> = {
  async image_left(t) {
    const batch = await fileBatch(t)
    const step = await batch.released(once(() => batch.setImage('/media/part_images/theirs.png')))
    assert.strictEqual(step('part_image').conflict, 'image_present')

    assert.notInclude(await batch.planned(), 'part_image')
  },

  async image_set(t) {
    const batch = await fileBatch(t)
    const step = await batch.released()
    assert.strictEqual(step('part_image').certainty, 'confirmed')
    assert.notInclude(await batch.planned(), 'part_image')

    await batch.setImage(null)

    assert.include(await batch.planned(), 'part_image')
  },

  async pdf_cleared(t) {
    const batch = await fileBatch(t)
    const step = await batch.released(once(() => batch.seedDatasheet('part', 144)))
    assert.strictEqual(step('datasheet_fill').conflict, 'datasheet_present')
    assert.deepEqual(await batch.codes(), ['datasheet_present'])

    await batch.clearPdf()

    assert.notInclude(await batch.planned(), 'datasheet_fill')
  },

  async pdf_replaced(t) {
    const batch = await fileBatch(t)
    const step = await batch.released()
    await batch.fake.deleteOwnRecord('attachment', step('datasheet_fill').remotePks[0]!)
    assert.include(await batch.codes(), 'known_attachment_changed')

    await batch.anotherPdf()
    assert.include(await batch.planned(), 'datasheet_fill')

    await batch.clearPdf()
    assert.notInclude(await batch.planned(), 'datasheet_fill')
  },

  async other_gone(t) {
    const batch = await fileBatch(t)
    let seeded = false
    const step = await batch.released(async (_phase, runId) => {
      const states = await batch.states(runId)
      const maker = states.find(({ kind }) => kind === 'add_manufacturer_part')!.remotePks[0]
      if (maker && !seeded) {
        seeded = true
        await batch.seedDatasheet('manufacturerpart', Number(maker))
      }
    })
    assert.strictEqual(step('manufacturer_datasheet').conflict, 'datasheet_present')
    assert.notInclude(await batch.planned(), 'manufacturer_datasheet')

    await batch.removeDatasheet()

    assert.include(await batch.planned(), 'manufacturer_datasheet')
  },
}

describe('what the pages promise of a Part’s files', () => {
  for (const [key, promise] of Object.entries(FILE_PROMISES)) {
    test(promise, CASES[key as FilePromise])
  }

  test('a datasheet kept as it was found stops the next round until its PDF is cleared', async (t) => {
    const batch = await fileBatch(t)
    const { pool } = batch.fixture.db
    await batch.price(REFUSED_PRICE)
    const runId = await batch.approved(await batch.next())
    await batch.fake.fault('attachment_drop_part')
    await batch.apply(runId)
    await batch.fake.fault('none')
    const lost = (await batch.states(runId)).find(({ kind }) => kind === 'datasheet_fill')!
    assert.strictEqual(lost.certainty, 'unknown')
    const { rows } = await pool.query(
      "SELECT pk::text FROM fake_part_attachment WHERE model_type = 'part'",
    )
    const remotePk = rows[0].pk as string
    await batch.fake.changeOwnRecord('attachment', remotePk)
    await answerEffect(batch, runId, lost.operationKey, { kind: 'name_record', remotePk })
    await answerEffect(batch, runId, lost.operationKey, { kind: 'keep_as_found', remotePk })
    await finishRound(pool, batch, runId)
    await batch.price(TAKEN_PRICE)
    assert.isNotEmpty(await batch.codes())

    await batch.clearPdf()

    assert.notInclude(await batch.planned(), 'datasheet_fill')
  })
})
