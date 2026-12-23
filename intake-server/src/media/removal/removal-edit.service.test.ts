import type { MediaLitViewRecipeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  PAGE,
  photoDigest,
  photoIds,
  type FakeMediaBatch,
} from '#test/support/fake-media-batch.ts'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import { removeEvidence, restoreEvidence } from './removal-edit.service.ts'

const [LOT, PART] = [testId('a', 1), testId('a', 2)]
const [BAG, GONE] = [testId('9', 1), testId('9', 2)]

const evidenceOf = (photos: number[]) => photos.map((n) => photoIds(n).evidence)
const change = (photos: number[]) => ({
  batchId: FAKE_BATCH,
  revision: '5',
  evidenceIds: evidenceOf(photos),
})
/** A crop of the photo `of`, unlike any other by its width. */
const crop = (index: number, of: number) => {
  const source = { ...originalVersion(of), digest: photoDigest(of) }
  const recipe = croppedFrom(source, index).recipe as MediaLitViewRecipeDto
  const region = { x: 0, y: 0, width: 40 + index, height: 50 }
  return {
    id: testId('c', index),
    of,
    recipe: {
      ...recipe,
      page_width: PAGE.width,
      page_height: PAGE.height,
      view: { ...recipe.view, region },
    },
    state: 'ready' as const,
  }
}

async function removing(batch: FakeMediaBatch, ...photos: number[]) {
  const db = fakeMediaBatch(batch)
  await removeEvidence(db.client, db.binding, new Set([LOT]), change(photos))
  return db
}
async function restoring(batch: FakeMediaBatch, ...photos: number[]) {
  const db = fakeMediaBatch(batch)
  await restoreEvidence(db.client, db.binding, change(photos))
  return db
}

describe('removal-edit.service', () => {
  test('each photo is recorded as removed at the edit’s revision', async () => {
    const { written } = await removing({ photos: [{ n: 1 }, { n: 2 }, { n: 3 }] }, 3, 1)

    assert.deepEqual(
      written('media_evidence_removal').map((row) => [row.evidence_id, row.removed, row.revision]),
      evidenceOf([1, 3]).map((id) => [id, true, '5']),
    )
  })

  test('an attachment of a removed photo is cleared, and any other is kept', async () => {
    const { written } = await removing(
      {
        photos: [{ n: 1 }, { n: 2 }],
        lots: [LOT],
        parts: [PART],
        attachments: [
          { subject: LOT, version: photoIds(2).original },
          { subject: PART, version: photoIds(1).original, destination: 'part_attachment' },
        ],
      },
      1,
    )

    const cleared = written('media_attachment_selection')
    assert.lengthOf(cleared, 1)
    assert.deepInclude(cleared[0], {
      subject_id: PART,
      subject_kind: 'part',
      mode: 'unset',
      version_id: null,
    })
  })

  test('confirmed images cut from it leave the lot, and the rest close up', async () => {
    const crops = [crop(11, 1), crop(12, 2), crop(13, 1), crop(14, 2)]
    const { written } = await removing(
      {
        photos: [{ n: 1 }, { n: 2 }],
        lots: [LOT],
        crops,
        images: [{ lot: LOT, part: crops[0]!.id, stock: crops.slice(1).map(({ id }) => id) }],
      },
      1,
    )

    assert.deepInclude(written('media_image_selection')[0], { subject_id: LOT, revision: '5' })
    assert.deepEqual(
      written('media_image_selection_item').map((row) => [
        row.role,
        row.position,
        row.derivation_id,
      ]),
      [
        ['stock_image', 1, crops[1]!.id],
        ['stock_image', 2, crops[3]!.id],
      ],
    )
  })

  test('a removal is refused whole for one photo it cannot remove', async () => {
    const photos = [{ n: 1 }, { n: 2, removed: true }]
    const pin = { match: 'public.media_approval_pin', reply: () => [{}] }

    await expect(removing({ photos }, 1, 2)).rejects.toMatchObject({
      code: 'media_evidence_removed',
    })
    await expect(removing({ photos }, 1, 9)).rejects.toMatchObject({ code: 'not_found' })
    await expect(removing({ photos, routes: [pin] }, 1)).rejects.toMatchObject({
      code: 'media_removal_refused',
    })
  })

  test('a restored photo returns to its group only while that is active', async () => {
    const { written } = await restoring(
      {
        photos: [
          { n: 1, removed: true, group: BAG },
          { n: 2, removed: true, group: GONE },
        ],
        groups: [
          { id: BAG, label: 'Bag' },
          { id: GONE, label: 'Gone', retired: true },
        ],
      },
      1,
      2,
    )

    assert.deepEqual(
      written('media_evidence_removal').map((row) => [row.evidence_id, row.removed]),
      evidenceOf([1, 2]).map((id) => [id, false]),
    )
    assert.deepEqual(
      written('media_group_selection').map((row) => [row.evidence_id, row.group_id]),
      [[photoIds(2).evidence, null]],
    )
  })

  test('a photo that is not removed cannot be restored', async () => {
    await expect(
      restoring({ photos: [{ n: 1, removed: true }, { n: 2 }] }, 1, 2),
    ).rejects.toMatchObject({ code: 'media_evidence_not_removed' })
  })
})
