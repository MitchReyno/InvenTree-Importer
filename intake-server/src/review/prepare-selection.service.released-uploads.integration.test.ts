import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import { seedOriginal } from '#test/support/stage-images.ts'
import { selectDatasheet } from '#test/support/stage-preparation.ts'

useSystemClock()

/** A lot that fills its Part's missing datasheet, whose first round is refused its stock. */
async function datasheetBatch(t: TestContext) {
  const batch = await releasedBatch(t, { option: 'fill_gaps_1' })
  const { fixture, batchId, a, fake } = batch
  await selectDatasheet(
    fixture,
    batchId,
    a,
    await seedOriginal(fixture, batchId, 'application/pdf'),
  )
  await batch.price(REFUSED_PRICE)
  const uploads = async () =>
    (await fake.records()).filter(
      ({ method, path, body }) =>
        method === 'POST' && path === '/api/attachment/' && /Datasheet/.test(String(body)),
    ).length
  return { ...batch, uploads }
}

describe('preparing again a file a settled round never uploaded', () => {
  test('one withheld for another datasheet is sent once that is gone', async (t) => {
    const batch = await datasheetBatch(t)
    const { fake, fixture, prepared, approved, apply, states, price, planned, uploads, round } =
      batch
    const runId = await approved(await prepared())
    await fake.seedMatch({
      attachments: [
        {
          pk: 6601,
          model_type: 'part',
          model_id: 144,
          attachment: '/media/attachments/part/144/ds.pdf',
          comment: 'Datasheet',
        },
      ],
    })
    await apply(runId)
    const withheld = (await states(runId)).find(({ kind }) => kind === 'datasheet_fill')!
    assert.strictEqual(withheld.conflict, 'datasheet_present')
    await price(TAKEN_PRICE)
    assert.deepEqual(await batch.codes(), ['datasheet_present'])

    await fixture.db.pool.query('DELETE FROM fake_attachment WHERE pk = 6601')

    assert.include(await planned(), 'datasheet_fill')
    assert.strictEqual((await round()).result.state, 'settled_complete')
    assert.strictEqual(await uploads(), 1)
  })

  test('one said not made that had landed is confirmed under the name InvenTree gives the second', async (t) => {
    const batch = await releasedBatch(t)
    const { fixture, batchId, a, fake, saidNotMade, round, apply, recover } = batch
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
    await selectDatasheet(fixture, batchId, a, pdf)
    await batch.price(REFUSED_PRICE)
    const first = await saidNotMade('attachment_drop_part')
    const lost = first.states.find(({ kind }) => kind === 'part_attachment')!
    assert.strictEqual(lost.conflict, 'create_not_made')
    // The lost upload held the stock back, so the round can still send it, and is refused.
    const recoveryIds = [await recover(first.runId, a, 'resume_effect')]
    await apply(first.runId, { recoveryIds })

    await batch.price(TAKEN_PRICE)
    const second = await round()

    assert.strictEqual(second.result.state, 'settled_complete', JSON.stringify(second.result))
    const { rows } = await fixture.db.pool.query<{ filename: string }>(
      "SELECT filename FROM fake_attachment WHERE model_type = 'part' AND bytes IS NOT NULL ORDER BY pk",
    )
    const [name, copy] = rows.map(({ filename }) => filename)
    assert.lengthOf(rows, 2)
    assert.strictEqual(copy, name!.replace('.pdf', '_copy001.pdf'))
    assert.lengthOf(await fake.items(), 1)
  })

  test('one uploaded stays the lot’s, and isn’t sent again', async (t) => {
    const batch = await datasheetBatch(t)
    const { fake, price, planned, uploads, round } = batch
    const first = await round()
    const upload = first.states.find(({ kind }) => kind === 'datasheet_fill')!
    assert.strictEqual(upload.certainty, 'confirmed')
    await price(TAKEN_PRICE)

    assert.notInclude(await planned(), 'datasheet_fill')

    await fake.deleteOwnRecord('attachment', upload.remotePks[0]!)
    assert.include(await batch.codes(), 'known_attachment_changed')
    assert.strictEqual(await uploads(), 1)
  })
})
