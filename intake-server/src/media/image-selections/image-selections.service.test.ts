import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { canonicalMedia } from '#/media/canonical.ts'
import { croppedFrom, MEDIA_BATCH, originalVersion } from '#test/support/media-inputs.ts'
import type { CurrentImageRow } from './image-selections.repository.ts'
import { currentImageSelections, imageSelections } from './image-selections.service.ts'

const [LOT, CLEARED] = [testId('a', 1), testId('a', 2)]
const crop = croppedFrom(originalVersion(1), 2)
const recipeBytes = Buffer.from(canonicalMedia(crop.recipe))

/** One image of the lot's latest selection. */
const row = (position: number, values: Partial<CurrentImageRow> = {}): CurrentImageRow => ({
  lot_id: LOT,
  revision: '3',
  role: position === 0 ? 'part_image' : 'stock_image',
  position,
  derivation_id: testId('c', position + 2),
  evidence_id: crop.evidenceId,
  recipe_bytes: recipeBytes,
  recipe_digest: sha256(recipeBytes),
  state: 'ready',
  digest: Buffer.alloc(32, 7),
  ...values,
})
/** A selection with no items: one row with no item columns. */
const cleared: CurrentImageRow = {
  lot_id: CLEARED,
  revision: '4',
  role: null,
  position: null,
  derivation_id: null,
  evidence_id: null,
  recipe_bytes: null,
  recipe_digest: null,
  state: null,
  digest: null,
}

const database = (...rows: CurrentImageRow[]) =>
  fakePool([{ match: 'media_image_selection', reply: () => rows }]).pool as unknown as PoolClient

describe('image-selections.service', () => {
  test("a lot's images are grouped in order, and a cleared lot has none", async () => {
    const [first, second] = await currentImageSelections(
      database(row(0), row(1, { state: null, digest: null }), cleared),
      MEDIA_BATCH,
    )

    assert.deepInclude(first, { lotId: LOT, revision: '3' })
    assert.deepEqual(
      first!.images.map(({ role, position, derivationId, digest }) => [
        role,
        position,
        derivationId,
        digest,
      ]),
      [
        ['part_image', 0, testId('c', 2), '07'.repeat(32)],
        ['stock_image', 1, testId('c', 3), null],
      ],
    )
    assert.deepEqual(second, { lotId: CLEARED, revision: '4', images: [] })
  })

  test('an item without its place or its derivation is refused', async () => {
    const read = (values: Partial<CurrentImageRow>) =>
      currentImageSelections(database(row(0, values)), MEDIA_BATCH)

    await expect(read({ position: null })).rejects.toThrow('image_selection_item_missing')
    await expect(read({ role: null })).rejects.toThrow('image_selection_item_missing')
    await expect(read({ recipe_bytes: null })).rejects.toThrow('image_selection_derivation_missing')
  })

  test('each image is shown with its recipe, and as queued until it is decoded', async () => {
    const shown = await imageSelections(
      database(row(0), row(1, { state: null }), cleared),
      MEDIA_BATCH,
    )

    assert.deepEqual(shown, [
      {
        lot_id: LOT,
        revision: '3',
        part_image: { version_id: testId('c', 2), recipe: crop.recipe as never, state: 'ready' },
        stock_images: [
          { version_id: testId('c', 3), recipe: crop.recipe as never, state: 'queued' },
        ],
      },
      { lot_id: CLEARED, revision: '4', part_image: null, stock_images: [] },
    ])
  })

  test('recipe bytes other than their digest names are refused', async () => {
    await expect(
      imageSelections(database(row(0, { recipe_digest: sha256('other') })), MEDIA_BATCH),
    ).rejects.toThrow('retained_bytes_corrupt')
  })
})
