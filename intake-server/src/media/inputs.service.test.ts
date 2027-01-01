import type { MediaSnapshotDto } from '@invimport/contracts'
import { MEDIA_INPUT_MAX_SUBJECTS, MEDIA_INPUT_MAX_VERSIONS } from '@invimport/contracts/media'
import { TEST_IDS, testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { fakeMediaBatch, FAKE_BATCH, photoIds } from '#test/support/fake-media-batch.ts'
import {
  decodedPhoto,
  NOTED_EVIDENCE,
  NOTED_INSTRUCTION,
  notedMedia,
} from '#test/support/noted-media.ts'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import { MediaInputUnavailableError } from './input-errors.ts'
import {
  assessMediaInputs,
  BATCH_MEDIA_SCOPE,
  decodeMediaInputs,
  readBatchMediaInputResult,
  readMediaInputScopeResults,
  readMediaInputScopes,
  resolveBatchMediaInputs,
  scopeMediaInputs,
} from './inputs.service.ts'

const LOT = TEST_IDS.lot
const PART = testId('8', 1)
const WAITING = testId('a', 2)
const { media } = notedMedia()

/** Two photos, the first linked to the lot, unless changed. */
function snapshot(changes: Partial<MediaSnapshotDto> = {}): MediaSnapshotDto {
  return {
    ...media,
    evidence: [decodedPhoto(1, { linked_subject_ids: [LOT] }), decodedPhoto(2)],
    ...changes,
  }
}

const versionsOf = (...args: Parameters<typeof scopeMediaInputs>) =>
  scopeMediaInputs(...args).versions.map((version) => version.versionId)

type Attachment = MediaSnapshotDto['attachments'][number]
const attachment = (values: Partial<Attachment> = {}): Attachment => ({
  id: testId('9', 1),
  subject_id: LOT,
  mode: 'selected',
  version_id: testId('6', 2),
  destination: 'lot_attachment',
  ...values,
})

/** The photo `n` with its original in another state. */
const waiting = (n: number, placed: Parameters<typeof decodedPhoto>[1] = {}) => {
  const photo = decodedPhoto(n, placed)
  return {
    ...photo,
    versions: photo.versions.map((version) => ({
      ...version,
      state: 'queued' as const,
      pages: [],
    })),
  }
}
const unavailable = (reason: string) => (error: unknown) =>
  error instanceof MediaInputUnavailableError && error.reason === reason
const refusal = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return error
  }
  return assert.fail('not refused')
}

describe('inputs.service', () => {
  test("a subject's scope is its linked evidence and what is attached to it", () => {
    assert.deepEqual(versionsOf(snapshot(), [LOT]), [testId('6', 1)])
    assert.deepEqual(versionsOf(snapshot({ attachments: [attachment()] }), [LOT, LOT]), [
      testId('6', 1),
      testId('6', 2),
    ])
    assert.deepEqual(versionsOf(snapshot(), [PART]), [])
  })

  test('a declined Part attachment stays out, and a declined lot attachment is kept', () => {
    const declined = { mode: 'declined', version_id: null } as const
    const part = attachment({ ...declined, subject_id: PART, destination: 'part_attachment' })
    const lot = attachment(declined)

    const inputs = scopeMediaInputs(snapshot({ attachments: [part, lot] }), [LOT, PART])

    assert.deepEqual(inputs.attachments, [lot])
    assert.deepEqual(inputs.subjectIds, [LOT, PART].sort())
  })

  test('a crop counts only when it is attached, with its original beside it', () => {
    const photo = decodedPhoto(1, { linked_subject_ids: [LOT] })
    const original = photo.versions[0]!
    const { recipe } = croppedFrom(
      { ...originalVersion(1), versionId: original.id, digest: original.digest },
      4,
    )
    const crop = { ...original, id: testId('6', 4), kind: 'derived' as const, recipe }
    const evidence = [{ ...photo, versions: [original, crop] }]
    const attached = attachment({ version_id: crop.id })

    assert.deepEqual(versionsOf({ ...media, evidence, groups: [] }, BATCH_MEDIA_SCOPE), [
      testId('6', 1),
    ])
    assert.deepEqual(versionsOf(snapshot({ evidence, attachments: [attached] }), [LOT]), [
      testId('6', 1),
      crop.id,
    ])
  })

  test('evidence still preparing blocks a subject, and is skipped by the batch', () => {
    const evidence = [waiting(1, { linked_subject_ids: [LOT] }), decodedPhoto(2)]

    assert.isTrue(
      unavailable('not_ready')(refusal(() => scopeMediaInputs(snapshot({ evidence }), [LOT]))),
    )
    assert.deepEqual(versionsOf(snapshot({ evidence }), BATCH_MEDIA_SCOPE), [testId('6', 2)])
  })

  test('evidence still preparing counts towards the limit, which is told first', () => {
    const linked = { linked_subject_ids: [LOT] }
    const evidence = [
      waiting(1, linked),
      ...Array.from({ length: MEDIA_INPUT_MAX_VERSIONS }, (_, index) =>
        decodedPhoto(index + 2, linked),
      ),
    ]
    const media = snapshot({ evidence, groups: [] })

    const { preparing, overLimit } = assessMediaInputs(media, [LOT])

    assert.deepEqual([preparing, overLimit], [true, true])
    assert.isTrue(unavailable('capacity')(refusal(() => scopeMediaInputs(media, [LOT]))))
  })

  test('a linked PDF too long to preview holds no lot up, and the lead is not given it', () => {
    const photo = decodedPhoto(1, { linked_subject_ids: [LOT] })
    const document = {
      ...photo,
      versions: photo.versions.map((version) => ({
        ...version,
        media_type: 'application/pdf' as const,
        state: 'limit_exceeded' as const,
        pages: [],
      })),
    }
    const evidence = [document, decodedPhoto(2)]

    assert.deepEqual(versionsOf(snapshot({ evidence }), [LOT]), [document.versions[0]!.id])
    assert.notInclude(
      versionsOf(snapshot({ evidence }), BATCH_MEDIA_SCOPE),
      document.versions[0]!.id,
    )
  })

  test('the lead is given a fetched datasheet only once it is linked, and its lot is given it then', () => {
    const source = { url: 'https://example.com/a.pdf', fetched_at: '2026-01-01T00:00:00.000Z' }
    const fetched = decodedPhoto(1, { fetched_from: source })
    const linked = { ...fetched, linked_subject_ids: [LOT] }
    const scoped = (item: typeof fetched, scope: Parameters<typeof scopeMediaInputs>[1]) =>
      versionsOf(snapshot({ evidence: [item, decodedPhoto(2)] }), scope)

    assert.deepEqual(scoped(fetched, BATCH_MEDIA_SCOPE), [testId('6', 2)])
    assert.deepEqual(scoped(linked, BATCH_MEDIA_SCOPE), [testId('6', 1), testId('6', 2)])
    assert.deepEqual(scoped(linked, [LOT]), [testId('6', 1)])
  })

  test('more subjects or versions than a manifest holds are refused', () => {
    const subjects = Array.from({ length: MEDIA_INPUT_MAX_SUBJECTS + 1 }, (_, n) =>
      testId('8', n + 1),
    )
    const evidence = Array.from({ length: MEDIA_INPUT_MAX_VERSIONS + 1 }, (_, n) => {
      const photo = decodedPhoto(1)
      const id = testId('6', n + 1)
      return { ...photo, id: testId('5', n + 1), versions: [{ ...photo.versions[0]!, id }] }
    })

    assert.isTrue(unavailable('capacity')(refusal(() => scopeMediaInputs(snapshot(), subjects))))
    assert.lengthOf(
      versionsOf(snapshot({ evidence: evidence.slice(1), groups: [] }), BATCH_MEDIA_SCOPE),
      MEDIA_INPUT_MAX_VERSIONS,
    )
    assert.isTrue(
      unavailable('capacity')(
        refusal(() => scopeMediaInputs(snapshot({ evidence, groups: [] }), BATCH_MEDIA_SCOPE)),
      ),
    )
  })

  test('a scope takes the notes of its own evidence and groups', () => {
    const lots = media.evidence.map((item) =>
      item.id === testId('5', 1) ? { ...item, linked_subject_ids: [LOT] } : item,
    )
    const lot = scopeMediaInputs({ ...media, evidence: lots }, [LOT])

    assert.deepEqual(
      lot.context.groups.map((group) => group.id),
      [NOTED_INSTRUCTION.groupId],
    )
    assert.deepEqual(lot.context.evidenceNotes, [])
    const batch = scopeMediaInputs(media, BATCH_MEDIA_SCOPE)
    assert.include(
      batch.context.evidenceNotes.map((note) => note.evidenceId),
      NOTED_EVIDENCE,
    )
  })

  test('a scope is written in the form its reader accepts', () => {
    const inputs = scopeMediaInputs(media, BATCH_MEDIA_SCOPE)

    assert.deepEqual(decodeMediaInputs(inputs.bytes, inputs.digest), inputs)
  })

  describe('read from a batch', () => {
    /** One lot with a decoded photo, and one whose photo is still preparing. */
    const batch = {
      lots: [LOT, WAITING],
      photos: [
        { n: 1, lots: [LOT] },
        { n: 2, lots: [WAITING], state: null },
      ],
    }
    const original = photoIds(1).original

    test('each scope is answered on its own, and says why it is blocked', async () => {
      const { client, binding } = fakeMediaBatch(batch)
      const scopes = [[LOT], [WAITING]]

      const [ready, blocked] = await readMediaInputScopeResults(client, binding, FAKE_BATCH, scopes)

      assert.isTrue(ready!.kind === 'ready' && ready.inputs.versions[0]!.versionId === original)
      assert.deepEqual(blocked, { kind: 'blocked', code: 'media_not_ready' })
      await expect(readMediaInputScopes(client, binding, FAKE_BATCH, scopes)).rejects.toMatchObject(
        {
          reason: 'not_ready',
        },
      )
    })

    test('a subject of another batch, or too many scopes, is refused', async () => {
      const { client, binding } = fakeMediaBatch(batch)
      const read = (scopes: string[][]) => readMediaInputScopes(client, binding, FAKE_BATCH, scopes)

      await expect(read([[testId('a', 9)]])).rejects.toMatchObject({ code: 'not_found' })
      await expect(read(Array.from({ length: 101 }, () => [LOT]))).rejects.toMatchObject({
        reason: 'capacity',
      })
      assert.lengthOf(await read(Array.from({ length: 100 }, () => [LOT])), 100)
    })

    test('a scope is checked against the batch’s subjects, without reading the rest of Capture', async () => {
      const { client, binding, queries } = fakeMediaBatch(batch)

      await readMediaInputScopes(client, binding, FAKE_BATCH, [[LOT]])

      assert.isTrue(queries.some(({ text }) => text.includes('capture_subject')))
      assert.isFalse(queries.some(({ text }) => text.includes('capture_selection')))
      await expect(
        readMediaInputScopes(client, { ...binding, actorId: testId('a', 9) }, FAKE_BATCH, [[LOT]]),
      ).rejects.toMatchObject({ code: 'not_found', statusCode: 404 })
    })

    test('the batch is read without the locks a command takes', async () => {
      const read = fakeMediaBatch(batch)
      const locked = fakeMediaBatch(batch)
      const locks = ({ queries }: typeof read) =>
        queries.filter(({ text }) => /advisory|for update/i.test(text)).length

      const result = await readBatchMediaInputResult(read.client, read.binding, FAKE_BATCH)
      const inputs = await resolveBatchMediaInputs(locked.client, locked.binding, FAKE_BATCH)

      assert.deepEqual(result, { kind: 'ready', inputs })
      assert.strictEqual(locks(read), 0)
      assert.isAbove(locks(locked), 0)
    })
  })
})
