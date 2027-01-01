import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import {
  FAKE_BATCH,
  FAKE_BINDING,
  fakeMediaBatch,
  photoIds,
  type FakePhoto,
} from '#test/support/fake-media-batch.ts'
import {
  processingMediaFor,
  readProcessingMediaScopes,
  reservedMediaFor,
  reserveProcessingMedia,
} from './media.service.ts'

const [READY, WAITING, PART] = [testId('a', 1), testId('a', 2), testId('a', 3)]

/** A photo of the first lot, and one `on` another subject, not decoded unless `state` says so. */
async function world(state: FakePhoto['state'] = null, on = WAITING) {
  const { pool } = fakeMediaBatch({
    lots: [READY, WAITING],
    parts: [PART],
    photos: [
      { n: 1, lots: [READY] },
      { n: 2, lots: [on], state },
    ],
    routes: [
      { match: 'AS backend_pid', reply: () => [{ backend_pid: 1, transaction_id: '7' }] },
      { match: 'pg_advisory_xact_lock', reply: () => [] },
    ],
  })
  const client = await pool.connect()
  const { snapshot } = await captureInTransaction(client, FAKE_BINDING, FAKE_BATCH)
  return { client, snapshot }
}
/** The lot linked to the batch's Part, as Capture's own read gives it. */
const linked = (snapshot: CaptureSnapshotDto, id: string): CaptureSnapshotDto => ({
  ...snapshot,
  lots: snapshot.lots.map((lot) => (lot.id === id ? { ...lot, part_subject_id: PART } : lot)),
})

describe('media.service', () => {
  test('one lot’s photo still decoding blocks that lot alone', async () => {
    const { client, snapshot } = await world()

    const scopes = await readProcessingMediaScopes(client, FAKE_BINDING, snapshot, [
      WAITING,
      READY,
      WAITING,
    ])

    assert.deepEqual([...scopes.keys()], [READY, WAITING])
    const ready = processingMediaFor(scopes, READY)
    assert(ready.available)
    assert.deepEqual(
      ready.inputs.versions.map((version) => version.versionId),
      [photoIds(1).original],
    )
    assert.deepInclude(processingMediaFor(scopes, WAITING), {
      available: false,
      blockedCode: 'media_not_ready',
    })
  })

  test('a lot waits for its Part’s photo as for its own', async () => {
    const { client, snapshot } = await world(null, PART)
    const read = async (capture: CaptureSnapshotDto) =>
      processingMediaFor(
        await readProcessingMediaScopes(client, FAKE_BINDING, capture, [READY]),
        READY,
      ).available

    assert.isTrue(await read(snapshot))
    assert.isFalse(await read(linked(snapshot, READY)))
  })

  test('each lot’s media is reserved for it, whatever order they are named in', async () => {
    const { client, snapshot } = await world('ready')

    const reserved = await reserveProcessingMedia(client, FAKE_BINDING, snapshot, [WAITING, READY])

    assert.deepEqual([...reserved.keys()], [READY, WAITING])
    for (const [lot, n] of [
      [READY, 1],
      [WAITING, 2],
    ] as const) {
      const { versions } = reservedMediaFor(reserved, lot)
      assert.deepEqual(
        versions.map((version) => version.versionId),
        [photoIds(n).original],
      )
    }
  })

  test('nothing is reserved while any of them is blocked, or for a lot not named', async () => {
    const { client, snapshot } = await world()

    await expect(
      reserveProcessingMedia(client, FAKE_BINDING, snapshot, [READY, WAITING]),
    ).rejects.toMatchObject({ code: 'media_not_ready' })
    await expect(
      reserveProcessingMedia(client, FAKE_BINDING, snapshot, [testId('a', 9)]),
    ).rejects.toMatchObject({ code: 'subject_not_found', statusCode: 404 })
    expect(() => reservedMediaFor(new Map(), READY)).toThrow(
      expect.objectContaining({ code: 'processing_media_reservation_missing' }),
    )
    expect(() => processingMediaFor(new Map(), READY)).toThrow(
      expect.objectContaining({ code: 'processing_media_scope_missing' }),
    )
  })
})
