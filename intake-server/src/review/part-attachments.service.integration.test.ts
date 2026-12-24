import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { existingPartBatch } from '#test/support/existing-part-batch.ts'
import { seedOriginal, seedPages } from '#test/support/stage-images.ts'
import { selectDatasheet } from '#test/support/stage-preparation.ts'

useSystemClock()

describe('part-attachments.service', () => {
  test('a file an earlier run uploaded is read, then used again or refused, never sent twice', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, batchId, a, b, prepared, plan, codes } = batch
    const { pool } = fixture.db
    const book = await seedOriginal(fixture, batchId, 'application/pdf')
    const pages = await seedPages(fixture, batchId, book)
    await selectDatasheet(fixture, batchId, a, pages)
    const first = await prepared()
    assert.isNull((await plan(first)).partAttachments[0]!.prior)
    await batch.apply(first)
    const uploads = async () =>
      (await pool.query("SELECT pk, comment FROM fake_part_attachment WHERE model_type = 'part'"))
        .rows
    const [upload] = await uploads()

    await batch.decide(b)
    const comment = (value: string) =>
      pool.query('UPDATE fake_part_attachment SET comment = $2 WHERE pk = $1', [upload.pk, value])
    await comment('Datasheet')
    assert.deepEqual(await codes([b]), ['known_attachment_changed'])
    await comment(upload.comment)

    const later = await prepared([b])
    const { prior } = (await plan(later)).partAttachments[0]!
    assert.strictEqual(prior!.pk, String(upload.pk))
    const { result } = await batch.apply(later)
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.lengthOf(await uploads(), 1)
  })
})
