import type { MediaLitViewRecipeDto } from '@invimport/contracts'
import { captureLot, captureSnapshot, testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  PAGE,
  photoDigest,
  photoIds,
  type FakeMediaBatch,
} from '#test/support/fake-media-batch.ts'
import { imageSourceInLot, selectImages } from './image-selection-edit.service.ts'

const LOT = testId('a', 1)

/** A crop of the photo `n`, `width` pixels wide. */
const recipe = (
  n: number,
  width: number,
  changes: Partial<MediaLitViewRecipeDto> = {},
): MediaLitViewRecipeDto => ({
  version: 'bench-intake-view/2',
  source_version_id: photoIds(n).original,
  source_digest: photoDigest(n),
  page: 1,
  page_width: PAGE.width,
  page_height: PAGE.height,
  view: {
    region: { x: 0, y: 0, width, height: 100 },
    quarter_turns: 0,
    straighten_millidegrees: 0,
  },
  light: {
    white_balance: false,
    contrast_clip_permille: null,
    gamma_thousandths: null,
    sharpen: false,
  },
  ...changes,
})

/** Confirms images for the lot, whose own photo is photo 1. */
async function confirm(
  images: { part?: MediaLitViewRecipeDto; stock?: MediaLitViewRecipeDto[]; lot?: string },
  batch: FakeMediaBatch = {},
  { retired = false } = {},
) {
  const db = fakeMediaBatch({ lots: [LOT], photos: [{ n: 1, lots: [LOT] }, { n: 2 }], ...batch })
  const lots = [captureLot({ id: LOT, ...(retired ? { retired: true as const } : {}) })]
  await selectImages(
    db.client,
    db.binding,
    {
      batchId: FAKE_BATCH,
      revision: '5',
      change: {
        kind: 'select_images',
        subject_id: images.lot ?? LOT,
        part_image: images.part ?? null,
        stock_images: images.stock ?? [],
      },
    },
    { ...captureSnapshot(), lots },
  )
  return db
}
const refusal = (code: string) => ({ code })

describe('image-selection-edit.service', () => {
  test('a new crop is requested as a decode of its original', async () => {
    const { written } = await confirm({ part: recipe(1, 100), stock: [recipe(1, 200)] })

    const derived = written('media_derivation')
    assert.deepEqual(
      derived.map((row) => [row.evidence_id, row.source_version_id]),
      [1, 1].map(() => [photoIds(1).evidence, photoIds(1).original]),
    )
    assert.deepEqual(
      written('media_decode_command').map((row) => row.derivation_id),
      derived.map((row) => row.id),
    )
    assert.deepEqual(
      written('media_image_selection_item').map((row) => [
        row.role,
        row.position,
        row.derivation_id,
      ]),
      [
        ['part_image', 0, derived[0]!.id],
        ['stock_image', 1, derived[1]!.id],
      ],
    )
  })

  test('stock images count from 1 even without a Part image', async () => {
    const { written } = await confirm({ stock: [recipe(1, 100), recipe(1, 200)] })

    assert.deepEqual(
      written('media_image_selection_item').map((row) => row.position),
      [1, 2],
    )
  })

  test('the same crop is reused while queued or ready, and asked for again once failed', async () => {
    const existing = (state: 'ready' | 'malformed' | null) =>
      confirm(
        { part: recipe(1, 100) },
        { crops: [{ id: testId('c', 11), of: 1, recipe: recipe(1, 100), state }] },
      )

    for (const state of ['ready', null] as const) {
      const { written } = await existing(state)
      assert.lengthOf(written('media_derivation'), 0)
      assert.strictEqual(written('media_image_selection_item')[0]!.derivation_id, testId('c', 11))
    }
    assert.lengthOf((await existing('malformed')).written('media_derivation'), 1)
  })

  test('an empty set clears the lot’s images', async () => {
    const { written } = await confirm({})

    assert.lengthOf(written('media_image_selection'), 1)
    assert.lengthOf(written('media_image_selection_item'), 0)
  })

  test('a crop must come from a photo of the lot that is still present', async () => {
    const removed = { photos: [{ n: 1, lots: [LOT], removed: true }] }

    await expect(confirm({ part: recipe(2, 100) })).rejects.toMatchObject(
      refusal('image_source_outside_lot'),
    )
    await expect(confirm({ part: recipe(1, 100) }, removed)).rejects.toMatchObject(
      refusal('media_evidence_removed'),
    )
    assert.isTrue(imageSourceInLot({ linked_subject_ids: [LOT] }, LOT))
    assert.isFalse(imageSourceInLot({ linked_subject_ids: [] }, LOT))
  })

  test('a recipe that does not describe the decoded page is refused', async () => {
    const outside = recipe(1, 100, {
      view: {
        region: { x: 600, y: 0, width: 100, height: 100 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
    })
    for (const part of [
      recipe(1, 100, { source_digest: photoDigest(2) }),
      recipe(1, 100, { page: 2 }),
      recipe(1, 100, { page_width: 641 }),
      outside,
    ]) {
      await expect(confirm({ part })).rejects.toMatchObject(refusal('invalid_recipe_source'))
    }
    await expect(
      confirm({ part: recipe(1, 100) }, { photos: [{ n: 1, lots: [LOT], state: null }] }),
    ).rejects.toMatchObject(refusal('invalid_recipe_source'))
  })

  test('the same crop twice, or a lot that is unknown or retired, is refused', async () => {
    const part = recipe(1, 100)

    await expect(confirm({ part, stock: [part] })).rejects.toMatchObject(
      refusal('duplicate_image_recipe'),
    )
    await expect(confirm({ lot: testId('a', 9) })).rejects.toMatchObject(refusal('not_found'))
    await expect(confirm({ part }, {}, { retired: true })).rejects.toMatchObject(
      refusal('lot_retired'),
    )
  })
})
