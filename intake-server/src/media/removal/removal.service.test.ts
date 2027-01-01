import type { PoolClient } from 'pg'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import {
  currentRemovals,
  removedEvidenceAndNotes,
  removedVersionIds,
  requirePresentEvidence,
  requirePresentVersion,
  selectionsOfVersions,
} from './removal.service.ts'

const BATCH = testId('b', 1)
const [REMOVED, RESTORED, UNTOUCHED] = [testId('d', 1), testId('d', 2), testId('d', 3)]
const NOTE = testId('e', 1)
const AT = new Date('2026-01-01T00:00:00.000Z')

/** A batch with one item removed and one restored, where version `n` belongs to item `n`. */
function database(
  rows = [
    [REMOVED, true, '4', AT],
    [RESTORED, false, '5', AT],
  ],
) {
  const { pool, queries } = fakePool([
    { match: 'from "media_evidence_removal"', reply: () => rows },
    {
      match: 'from "media_version"',
      reply: (values) =>
        values.includes(testId('c', 1))
          ? [[REMOVED]]
          : values.includes(testId('c', 2))
            ? [[RESTORED]]
            : [],
    },
    { match: 'from "media_evidence_note"', reply: () => [[NOTE]] },
    { match: 'FROM public.media_version v', reply: () => [{ id: testId('c', 1) }] },
  ])
  return { client: pool as unknown as PoolClient, queries }
}

describe('removal.service', () => {
  test("each item's latest removal says whether it is removed", async () => {
    const states = await currentRemovals(database().client, BATCH)

    assert.deepEqual(states.get(REMOVED), {
      evidenceId: REMOVED,
      removed: true,
      revision: '4',
      createdAt: AT,
    })
    assert.isFalse(states.get(RESTORED)?.removed)
    assert.isUndefined(states.get(UNTOUCHED))
  })

  test('an edit of a removed item is refused, and of a restored one is not', async () => {
    const { client } = database()

    await requirePresentEvidence(client, BATCH, [RESTORED, UNTOUCHED])
    await expect(requirePresentEvidence(client, BATCH, [UNTOUCHED, REMOVED])).rejects.toMatchObject(
      {
        code: 'media_evidence_removed',
        statusCode: 409,
      },
    )
  })

  test("a version stands or falls with its item, and an unknown one is the caller's", async () => {
    const { client } = database()

    await requirePresentVersion(client, BATCH, testId('c', 2))
    await requirePresentVersion(client, BATCH, testId('c', 9))
    await expect(requirePresentVersion(client, BATCH, testId('c', 1))).rejects.toMatchObject({
      code: 'media_evidence_removed',
    })
  })

  test('removed versions are read only when some are asked about', async () => {
    const { client, queries } = database()

    assert.strictEqual((await removedVersionIds(client, BATCH, [])).size, 0)
    assert.lengthOf(queries, 0)
    assert.deepEqual(
      [...(await removedVersionIds(client, BATCH, [testId('c', 1), testId('c', 2)]))],
      [testId('c', 1)],
    )
  })

  test("a removal takes its item's notes with it", async () => {
    const some = await removedEvidenceAndNotes(database().client, BATCH)
    const none = await removedEvidenceAndNotes(database([[RESTORED, false, '5', AT]]).client, BATCH)

    assert.deepEqual([[...some.evidence], [...some.notes]], [[REMOVED], [NOTE]])
    assert.deepEqual([none.evidence.size, none.notes.size], [0, 0])
  })

  test('only a selection that names one of the versions is found', () => {
    const selection = (
      index: number,
      version_id: string | null,
      mode: 'selected' | 'declined' = 'selected',
    ): MediaSnapshotDto['attachments'][number] => ({
      id: testId('f', index),
      subject_id: testId('a', index),
      mode,
      version_id,
      destination: 'lot_attachment',
    })
    const named = selection(1, testId('c', 1))

    assert.deepEqual(
      selectionsOfVersions(
        [named, selection(2, testId('c', 2)), selection(3, null, 'declined')],
        new Set([testId('c', 1)]),
      ),
      [named],
    )
  })
})
