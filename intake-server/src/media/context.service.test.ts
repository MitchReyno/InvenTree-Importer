import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  FAKE_BINDING,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import {
  activeMediaGroups,
  retainedImageVersion,
  retainEvidenceNote,
  retainGroupHistory,
} from './context.service.ts'
import { mediaSnapshot } from './read.service.ts'

const [BAG, REEL] = [testId('9', 1), testId('9', 2)]
const AT = '2026-01-01 00:00:00+00'

describe('context.service', () => {
  test('a retired group is left out, and a renamed one has its new name', async () => {
    const renamed = [testId('9', 9), FAKE_BATCH, BAG, '4', 'Bag 1', false, FAKE_BINDING.actorId, AT]
    const groups = [
      { id: BAG, label: 'Bag' },
      { id: REEL, label: 'Reel', retired: true },
    ]
    const named = fakeMediaBatch({ groups }).client
    const both = fakeMediaBatch({
      groups: groups.slice(0, 1),
      routes: [{ match: 'from "media_group_history"', reply: () => [renamed] }],
    }).client

    assert.deepEqual(await activeMediaGroups(named, FAKE_BATCH), [{ id: BAG, label: 'Bag' }])
    assert.deepEqual(await activeMediaGroups(both, FAKE_BATCH), [{ id: BAG, label: 'Bag 1' }])
  })

  test('notes and group changes are appended at their revision', async () => {
    const { client, written } = fakeMediaBatch()

    await retainEvidenceNote(client, FAKE_BATCH, 'actor', photoIds(1).evidence, '5', 'Blurred.')
    await retainGroupHistory(client, FAKE_BATCH, 'actor', BAG, '6', 'Bag 1', false)

    assert.deepInclude(written('media_evidence_note')[0], {
      evidence_id: photoIds(1).evidence,
      revision: '5',
      text: 'Blurred.',
    })
    assert.deepInclude(written('media_group_history')[0], {
      group_id: BAG,
      revision: '6',
      label: 'Bag 1',
      retired: false,
    })
  })

  test('a snapshot carries the latest note of each photo and instruction of each group', async () => {
    const { client, binding } = fakeMediaBatch({
      photos: [{ n: 1 }, { n: 2 }],
      groups: [
        { id: BAG, label: 'Bag' },
        { id: REEL, label: 'Reel' },
      ],
      routes: [
        {
          match: 'from "media_evidence_note"',
          reply: () => [
            [
              testId('8', 1),
              FAKE_BATCH,
              photoIds(2).evidence,
              '4',
              'Blurred.',
              FAKE_BINDING.actorId,
              AT,
            ],
          ],
        },
        {
          match: 'from "capture_instruction"',
          reply: () => [[testId('8', 2), REEL, '3', 'One reel.', FAKE_BINDING.actorId, AT]],
        },
      ],
    })

    const { evidence, groups } = await mediaSnapshot(client, binding, FAKE_BATCH)

    const note = { actor_id: FAKE_BINDING.actorId, created_at: '2026-01-01T00:00:00.000Z' }
    assert.deepEqual(
      evidence.map((item) => item.note),
      [undefined, { id: testId('8', 1), version: '4', text: 'Blurred.', ...note }],
    )
    assert.deepEqual(
      groups.map((group) => group.note),
      [undefined, { id: testId('8', 2), version: '3', text: 'One reel.', ...note }],
    )
  })

  test('a logo image is one the database finds as a retained PNG or JPEG', async () => {
    const found = (rows: string[][]) =>
      retainedImageVersion(
        fakeMediaBatch({ routes: [{ match: 'from "media_version"', reply: () => rows }] }).client,
        FAKE_BATCH,
        photoIds(1).evidence,
        photoIds(1).original,
      )

    assert.isTrue(await found([[photoIds(1).original]]))
    assert.isFalse(await found([]))
  })
})
