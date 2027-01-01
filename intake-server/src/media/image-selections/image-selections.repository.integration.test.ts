import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { existingPartBatch } from '#test/support/existing-part-batch.ts'
import { confirmImages, crops, seedCrop, seedOriginal } from '#test/support/stage-images.ts'
import { selectCurrentImageSelections } from './image-selections.repository.ts'

useSystemClock()

describe('image-selections.repository', () => {
  test('each lot’s last images are read, with the bytes of every crop that was made', async (t) => {
    const { fixture, batchId, a, b } = await existingPartBatch(t)
    const [part, photo] = await crops(fixture, batchId, a, 2)
    const original = await seedOriginal(fixture, batchId, 'image/png', [a])
    const waiting = await seedCrop(fixture, batchId, original, 'malformed')
    await confirmImages(fixture, batchId, a, null, [photo!])
    await confirmImages(fixture, batchId, a, part!, [photo!, waiting])
    await confirmImages(fixture, batchId, b, null, [])

    const { rows: chosen } = await transaction(fixture.db.pool, (client) =>
      selectCurrentImageSelections(client, batchId),
    )

    const ofA = chosen.filter(({ lot_id }) => lot_id === a)
    assert.deepEqual(
      ofA.map(({ role, derivation_id }) => [role, derivation_id]),
      [
        ['part_image', part],
        ['stock_image', photo],
        ['stock_image', waiting],
      ],
    )
    const { rows } = await fixture.db.pool.query<{ id: string; blob_digest: Buffer }>(
      'SELECT id, blob_digest FROM media_version WHERE id = ANY($1)',
      [[part, photo]],
    )
    for (const { id, blob_digest } of rows) {
      assert.deepEqual(ofA.find(({ derivation_id }) => derivation_id === id)!.digest, blob_digest)
    }
    assert.lengthOf(rows, 2)
    const ofB = chosen.filter(({ lot_id }) => lot_id === b)
    assert.lengthOf(ofB, 1)
    assert.deepInclude(ofB[0], { role: null, derivation_id: null, digest: null })
  })
})
