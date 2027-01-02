import type { Route } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  photoIds,
  type FakeMediaBatch,
} from '#test/support/fake-media-batch.ts'
import {
  inboxEvidenceCounts,
  inboxThumbnail,
  mediaRemovalImpact,
  mediaSnapshot,
  operatorMediaSnapshot,
} from './read.service.ts'

const LOT = testId('a', 1)
const [EARLY, LATE] = [testId('f', 1), testId('f', 2)]

const operatorView = (batch: FakeMediaBatch) => {
  const { client, binding } = fakeMediaBatch(batch)
  return operatorMediaSnapshot(client, binding, FAKE_BATCH)
}
const impact = (batch: FakeMediaBatch, ...photos: number[]) => {
  const { client, binding } = fakeMediaBatch(batch)
  const ids = photos.map((n) => photoIds(n).evidence)
  return mediaRemovalImpact(client, binding, FAKE_BATCH, ids)
}

/** Both approvals pinned the first photo; `runs` are the approvals whose run is retained. */
const pinned = (runs: string[]): Route[] => [
  {
    match: 'SELECT DISTINCT v.evidence_id, p.approval_id',
    reply: () =>
      [LATE, EARLY].map((approval_id) => ({ evidence_id: photoIds(1).evidence, approval_id })),
  },
  {
    match: 'FROM public.executor_run r',
    reply: () =>
      runs.map((approval_id) => ({
        approval_id,
        approved_at: new Date(approval_id === EARLY ? '2026-01-02' : '2026-01-03'),
      })),
  },
]

describe('read.service', () => {
  test('a removed photo is listed apart from the evidence', async () => {
    const { client, binding } = fakeMediaBatch({ photos: [{ n: 1 }, { n: 2, removed: true }] })

    const snapshot = await mediaSnapshot(client, binding, FAKE_BATCH)

    assert.deepEqual(
      snapshot.evidence.map((item) => item.id),
      [photoIds(1).evidence],
    )
    assert.deepEqual(
      snapshot.removed?.map((item) => item.id),
      [photoIds(2).evidence],
    )
  })

  test('a batch of another actor, target or context is not found', async () => {
    const { client, binding } = fakeMediaBatch()

    for (const other of ['actorId', 'targetId', 'targetContextId']) {
      await expect(
        mediaSnapshot(client, { ...binding, [other]: testId('a', 9) }, FAKE_BATCH),
      ).rejects.toMatchObject({ code: 'not_found', statusCode: 404 })
    }
    const swapped = { ...binding, actorId: binding.targetId, targetId: binding.actorId }
    await expect(mediaSnapshot(client, swapped, FAKE_BATCH)).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  test('the operator sees the earliest approval that used a photo', async () => {
    const snapshot = await operatorView({
      photos: [{ n: 1 }, { n: 2 }],
      routes: pinned([EARLY, LATE]),
    })

    assert.deepEqual(
      snapshot.evidence.map((item) => item.pinned_by),
      [{ approval_id: EARLY, approved_at: '2026-01-02T00:00:00.000Z' }, undefined],
    )
  })

  test('a pin whose approval has no run is refused', async () => {
    await expect(operatorView({ routes: pinned([EARLY]) })).rejects.toThrow('media_pin_without_run')
  })

  test('removing photos together can leave a lot bare when neither does alone', async () => {
    const batch = { lots: [LOT], photos: [1, 2].map((n) => ({ n, lots: [LOT] })) }

    const both = await impact(batch, 2, 1)

    assert.deepEqual(both.evidence_ids, [photoIds(1).evidence, photoIds(2).evidence])
    assert.notDeepEqual(
      { ...both, evidence_ids: [] },
      { ...(await impact(batch, 1)), evidence_ids: [] },
    )
  })

  test('the impact of a removed or unknown photo is refused', async () => {
    const batch = { photos: [{ n: 1 }, { n: 2, removed: true }] }

    await expect(impact(batch, 1, 2)).rejects.toMatchObject({ code: 'media_evidence_removed' })
    await expect(impact(batch, 1, 3)).rejects.toMatchObject({ code: 'not_found' })
  })

  test('the inbox counts photos, documents and the rest, and shows the first page', async () => {
    const types = ['image/png', 'image/jpeg', 'application/pdf', 'application/octet-stream']
    let pages: unknown[][] = [[photoIds(1).preview, 'Photo 1', 400, 300]]
    const { client } = fakeMediaBatch({
      routes: [
        { match: /^select "media_version"."media_type"/, reply: () => types.map((type) => [type]) },
        { match: /^select "media_preview"."id", "media_evidence"."label"/, reply: () => pages },
      ],
    })

    assert.deepEqual(await inboxEvidenceCounts(client, FAKE_BATCH), {
      photos: 2,
      documents: 1,
      other: 1,
    })
    assert.deepEqual(await inboxThumbnail(client, FAKE_BATCH), {
      preview_id: photoIds(1).preview,
      label: 'Photo 1',
      width: 400,
      height: 300,
      sizes: [
        { size: 'thumb', width: 320, height: 240 },
        { size: 'full', width: 400, height: 300 },
      ],
    })
    pages = []
    assert.isNull(await inboxThumbnail(client, FAKE_BATCH))
  })
})
