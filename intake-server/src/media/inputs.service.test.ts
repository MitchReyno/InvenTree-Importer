import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { MEDIA_INPUT_MAX_VERSIONS, type MediaSnapshotDto } from '@invimport/contracts'
import { checked, testId } from '@invimport/contracts/testing'
import { decodedPhoto } from '#test/support/noted-media.ts'
import { MediaInputUnavailableError } from './input-errors.ts'
import { scopeMediaInputs } from './inputs.service.ts'

useSystemClock()

const LOT = testId('2', 1)
const PART = testId('3', 1)

type Evidence = MediaSnapshotDto['evidence'][number]

/** The lot's photos, `count` of them, with distinct IDs. */
function photos(count: number): Evidence[] {
  return Array.from({ length: count }, (_, index) => {
    const photo = decodedPhoto(1, { linked_subject_ids: [LOT] })
    const id = testId('5', index + 1)
    return {
      ...photo,
      id,
      versions: photo.versions.map((version) => ({
        ...version,
        id: testId('6', index + 1),
        evidence_id: id,
        pages: version.pages.map((page) => ({ ...page, preview_id: testId('7', index + 1) })),
      })),
    }
  })
}

/**
 * A note of 5,000 characters on each photo, so 60 photos pass 256 KiB while under the version limit.
 * Each upload, link and note raises the media revision, so the notes' versions follow the first two.
 */
function longNotes(evidence: Evidence[]): Evidence[] {
  return evidence.map((photo, index) => ({
    ...photo,
    note: {
      id: testId('4', index + 1),
      version: String(1 + 2 * evidence.length + index + 1),
      text: 'n'.repeat(5000),
      actor_id: testId('1', 1),
      created_at: '2026-11-02T03:00:00.000Z',
    },
  }))
}

/** The refusal's reason and whether it names a selected Part attachment. */
function refusal(evidence: Evidence[], attached: boolean) {
  const media = checked('MediaSnapshot', {
    batch_id: testId('1', 2),
    revision: '200',
    evidence,
    groups: [],
    attachments: [
      {
        id: testId('8', 1),
        subject_id: PART,
        mode: attached ? 'selected' : 'unset',
        version_id: attached ? evidence[0].versions[0].id : null,
        destination: 'part_attachment',
      },
    ],
    derivations: [],
  } satisfies MediaSnapshotDto)
  try {
    scopeMediaInputs(media, [LOT, PART])
  } catch (error) {
    assert.instanceOf(error, MediaInputUnavailableError)
    return [error.reason, error.partAttachment]
  }
  return undefined
}

describe('media inputs', () => {
  test('a scope within its limits is not refused, attachment or not', () => {
    assert.strictEqual(refusal(photos(60), true), undefined)
    assert.strictEqual(refusal(photos(60), false), undefined)
  })

  const refusals = [
    ['too many versions', 'capacity', () => photos(MEDIA_INPUT_MAX_VERSIONS + 1)],
    ['too many bytes', 'capacity', () => longNotes(photos(60))],
    [
      'a photo still preparing',
      'not_ready',
      () => {
        const [first, second] = photos(2)
        const preparing = {
          ...second.versions[0],
          state: 'queued' as const,
          decoder_build: null,
          pages: [],
        }
        return [first, { ...second, versions: [preparing] }]
      },
    ],
  ] as const
  for (const [cause, reason, held] of refusals) {
    test(`a refusal for ${cause} says whether a Part attachment is selected`, () => {
      assert.deepEqual(refusal(held(), true), [reason, true])
      assert.deepEqual(refusal(held(), false), [reason, false])
    })
  }
})
