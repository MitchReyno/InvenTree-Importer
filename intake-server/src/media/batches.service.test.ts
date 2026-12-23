import { assert, describe, expect, test } from 'vitest'
import { fakeMediaBatch, FAKE_BATCH, FAKE_STREAM } from '#test/support/fake-media-batch.ts'
import { lockMediaBatch, requireUploadCapacity, tryLockMediaRevision } from './batches.service.ts'

const lock = (batch: Parameters<typeof fakeMediaBatch>[0], expected: string) => {
  const { client, binding } = fakeMediaBatch(batch)
  return lockMediaBatch(client, binding, FAKE_BATCH, expected)
}

describe('batches.service', () => {
  test('a batch is locked for an edit of the revision the editor saw', async () => {
    assert.strictEqual((await lock({ revision: '4' }, '4')).streamId, FAKE_STREAM)
    await expect(lock({ revision: '5' }, '4')).rejects.toMatchObject({
      code: 'revision_conflict',
      statusCode: 412,
    })
  })

  test('an archived batch takes no edit', async () => {
    await expect(lock({ archived: true }, '4')).rejects.toMatchObject({ code: 'batch_archived' })
  })

  test('a batch takes 200 uploads, removed ones included', async () => {
    const holding = (count: number) =>
      fakeMediaBatch({
        photos: Array.from({ length: count }, (_, index) => ({ n: index + 1, removed: true })),
      }).client

    await requireUploadCapacity(holding(199), FAKE_BATCH)
    await expect(requireUploadCapacity(holding(200), FAKE_BATCH)).rejects.toMatchObject({
      code: 'media_capacity',
    })
  })

  test('background work learns at once whether the batch is free', async () => {
    const trying = (locked: boolean) =>
      tryLockMediaRevision(
        fakeMediaBatch({
          routes: [{ match: 'pg_try_advisory_xact_lock', reply: () => [{ locked }] }],
        }).client,
        FAKE_BATCH,
      )

    assert.isTrue(await trying(true))
    assert.isFalse(await trying(false))
  })
})
