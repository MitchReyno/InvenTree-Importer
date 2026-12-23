import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { MEDIA_INPUT_MAX_VERSIONS, type MediaSnapshotDto } from '@invimport/contracts'
import { checked, TEST_IDS, testId } from '@invimport/contracts/testing'
import { fakeMediaBatch, FAKE_BATCH, photoIds } from '#test/support/fake-media-batch.ts'
import { linkedPhotos, withPhotoNotes } from '#test/support/noted-media.ts'
import { MediaInputUnavailableError } from './input-errors.ts'
import { readMediaInputScopeResults, scopeMediaInputs } from './inputs.service.ts'

useSystemClock()

const LOT = testId('2', 1)
const PART = testId('3', 1)
const OTHER_PART = testId('3', 2)

type Attached = 'part' | 'other-part' | 'lot' | 'none'

const SUBJECTS = { part: PART, 'other-part': OTHER_PART, lot: LOT, none: PART }

type Media = Partial<Pick<MediaSnapshotDto, 'evidence' | 'groups'>>

/**
 * 200 kB of photo notes, then ten group instructions of 8 kB. The instructions are Capture edits,
 * so they can take the batch's media past what one media edit may return.
 */
function longNotes(): Media {
  const groups = Array.from({ length: 10 }, (_, index) => ({
    id: testId('9', index + 1),
    label: `Bag ${index + 1}`,
    note: {
      id: testId('4', index + 1),
      // After the batch, its lot, its Part and their link.
      version: String(index + 5),
      text: 'i'.repeat(8000),
      actor_id: TEST_IDS.actor,
      created_at: '2026-11-02T04:00:00.000Z',
    },
  }))
  const evidence = withPhotoNotes(linkedPhotos(40, LOT), 5000).map((photo, index) => ({
    ...photo,
    group_id: groups[index % 10].id,
    linked_subject_ids: [index % 2 ? PART : LOT],
  }))
  return { evidence, groups }
}

/** The refusal's reason and whether it names a selected Part attachment. */
function refusal({ evidence = [], groups = [] }: Media, attached: Attached) {
  const media = checked('MediaSnapshot', {
    batch_id: testId('1', 2),
    revision: '300',
    evidence,
    groups,
    attachments: [
      {
        id: testId('8', 1),
        subject_id: SUBJECTS[attached],
        mode: attached === 'none' ? 'unset' : 'selected',
        version_id: attached === 'none' ? null : evidence[0].versions[0].id,
        destination: attached === 'lot' ? 'lot_attachment' : 'part_attachment',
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
    assert.strictEqual(refusal({ evidence: linkedPhotos(60, LOT) }, 'part'), undefined)
    assert.strictEqual(refusal({ evidence: linkedPhotos(60, LOT) }, 'none'), undefined)
  })

  const refusals = [
    [
      'too many versions',
      'capacity',
      () => ({ evidence: linkedPhotos(MEDIA_INPUT_MAX_VERSIONS + 1, LOT) }),
    ],
    ['too many bytes', 'capacity', longNotes],
    [
      'a photo still preparing',
      'not_ready',
      () => {
        const [first, second] = linkedPhotos(2, LOT)
        const preparing = {
          ...second.versions[0],
          state: 'queued' as const,
          decoder_build: null,
          pages: [],
        }
        return { evidence: [first, { ...second, versions: [preparing] }] }
      },
    ],
  ] as const
  for (const [cause, reason, held] of refusals) {
    test(`a refusal for ${cause} says whether a Part attachment is selected`, () => {
      assert.deepEqual(refusal(held(), 'part'), [reason, true])
      assert.deepEqual(refusal(held(), 'none'), [reason, false])
      // A session can take the lot's own attachment, so it never holds the lot.
      assert.deepEqual(refusal(held(), 'lot'), [reason, false])
      // Nor does the attachment of a Part the lot isn't linked to.
      assert.deepEqual(refusal(held(), 'other-part'), [reason, false])
    })
  }
  test('the read says a Part attachment is selected beside a photo still preparing', async () => {
    const read = async (version: string | null) => {
      const { client, binding } = fakeMediaBatch({
        lots: [LOT],
        parts: [PART],
        photos: [
          { n: 1, lots: [LOT] },
          { n: 2, lots: [LOT], state: null },
        ],
        attachments: [{ subject: PART, version, destination: 'part_attachment' }],
      })
      return readMediaInputScopeResults(client, binding, FAKE_BATCH, [[LOT, PART]])
    }
    const blocked = { kind: 'blocked', code: 'media_not_ready' }

    assert.deepEqual<unknown>(await read(photoIds(1).original), [
      { ...blocked, partAttachment: true },
    ])
    assert.deepEqual<unknown>(await read(null), [blocked])
  })
})
