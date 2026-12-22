import { assert, test, describe } from 'vitest'
import { materialize } from '#/review/model.ts'
import type { CaptureReviewContext } from '#/capture/review-context.service.ts'
import {
  reviewVectorSnapshot,
  VECTOR_LOT_A,
  VECTOR_LOT_B,
  VECTOR_MEDIA_DIGESTS,
  VECTOR_PART,
} from '#test/support/review-vectors.ts'

describe('review-vectors', () => {
  // SHA-256 of sorted-key JSON built by hand from the fixture, outside this code.
  const EXPECTED = {
    withoutMedia: {
      selection: 'ade1f1950fe513d6af61e964e079b0f07198aabe646d50dd140310501ef22fb1',
      digest: {
        [VECTOR_PART]: '7b60d6bfabaf63e380bbdf6ead4c70b459ac9ec2bd0d3349d2a19e222e719cb7',
        [VECTOR_LOT_A]: '102559c8eaa994d318493f5aeed296396c8a704db74b80892b7ef8580702cf11',
        [VECTOR_LOT_B]: '24463ba7df5139983cccc0dd2aa6d19fcea7ce92a9aef5a4f75ae0cbbb1d20a7',
      },
      fact: {
        [VECTOR_PART]: 'b474ceea42a7da0b671e60fed314f1fddff9ce239f31849945c2b4ee2b5ca257',
        [VECTOR_LOT_A]: '3a5c74ba77a980d22a788f51f4da0dc900152806b96771d534d3c564b0dc89c0',
        [VECTOR_LOT_B]: '61582651f0810928923a9922530e21d02c1cdf111cabd19b13371299d4dbe14c',
      },
    },
    withMedia: {
      selection: 'cec6ad0481cbf23d7feb8dc08c0cb075a18cf314fa058e7a0efe9aee662a1fd8',
      digest: {
        [VECTOR_PART]: '3b4d9de97cbd5c82ca7c7d9634f0b99efd2468c5220cb657d78a5b6985ed0422',
        [VECTOR_LOT_A]: 'abeadae917b468052ba4c830202294ca03f82dc96763ef53198cb6e2f59ee41d',
        [VECTOR_LOT_B]: 'e6be6debb5740bc9f070a4bb61c25e8abe183edc8a9c649b8006e201d870bbdd',
      },
      fact: {
        [VECTOR_PART]: '2d3d242c2dfa464ef9c4ae39b6922cfe34304c6a56ba4d75164866c7afc9f86a',
        [VECTOR_LOT_A]: 'f650c90450b0fbecb605878695061fc73ad209051b7222aea9f00c2f7e6f97c8',
        [VECTOR_LOT_B]: '8b73b24b76bed3a21836f1182918bfb440cc72613293060afbe9d88d55eacba0',
      },
    },
  } as const

  function digests(media: ReadonlyMap<string, string>) {
    const material = materialize(reviewVectorSnapshot, [VECTOR_LOT_B, VECTOR_LOT_A], media)
    const bySubject = (value: 'digest' | 'factDigest') =>
      Object.fromEntries(
        material.subjects.map((subject) => [subject.subjectId, subject[value].toString('hex')]),
      )
    return {
      selection: material.digest.toString('hex'),
      digest: bySubject('digest'),
      fact: bySubject('factDigest'),
    }
  }

  test('review and selection bytes without media match the independent vectors', () => {
    assert.deepEqual(digests(new Map()), EXPECTED.withoutMedia)
  })

  test('review and selection bytes with media match the independent vectors', () => {
    assert.deepEqual(digests(VECTOR_MEDIA_DIGESTS), EXPECTED.withMedia)
  })

  function successorContext(): CaptureReviewContext {
    return {
      retiredLotIds: new Set([VECTOR_LOT_A]),
      retired: [],
      predecessors: new Map([[VECTOR_LOT_B, [VECTOR_LOT_A]]]),
      dispositions: new Map(),
    }
  }

  test('linked media on a retired predecessor counts as supporting evidence', () => {
    const snapshot = { ...reviewVectorSnapshot, notes: [] }
    const without = materialize(snapshot, [VECTOR_LOT_B], new Map(), successorContext())
    assert.deepEqual(
      without.warnings.map((warning) => warning.code),
      ['no_supporting_evidence'],
    )

    const linked = materialize(
      snapshot,
      [VECTOR_LOT_B],
      new Map(),
      successorContext(),
      new Set([VECTOR_LOT_A]),
    )
    assert.deepEqual(linked.warnings, [])
  })

  test('a Part dismissal invalidates lot reviews but not the lot dismissal binding', () => {
    const snapshot = {
      ...reviewVectorSnapshot,
      notes: [],
      parts: [
        ...reviewVectorSnapshot.parts,
        { ...reviewVectorSnapshot.parts[0], id: '21000000-0000-4000-8000-000000000021' },
      ],
      lots: [
        ...reviewVectorSnapshot.lots,
        {
          ...reviewVectorSnapshot.lots[0],
          id: '32000000-0000-4000-8000-000000000032',
          contribution_key: '42000000-0000-4000-8000-000000000042',
          part_subject_id: '21000000-0000-4000-8000-000000000021',
        },
      ],
    }
    const empty: CaptureReviewContext = {
      retiredLotIds: new Set(),
      retired: [],
      predecessors: new Map(),
      dispositions: new Map(),
    }
    const before = materialize(snapshot, [VECTOR_LOT_B], new Map(), empty)
    const partWarning = before.warnings.find((value) => value.code === 'possible_duplicate_part')!
    const lotWarning = before.warnings.find((value) => value.code === 'no_supporting_evidence')!
    const record = (id: string, subjectId: string, code: string, digest: string) => ({
      id,
      subjectId,
      code,
      dependencyDigest: digest,
      reason: 'Checked on the bench',
      actorId: reviewVectorSnapshot.actor_id,
      createdAt: '2026-11-02T00:00:00.000Z',
    })
    const lotDismissed: CaptureReviewContext = {
      ...empty,
      dispositions: new Map([
        [
          VECTOR_LOT_B,
          [
            record(
              '82000000-0000-4000-8000-000000000082',
              VECTOR_LOT_B,
              lotWarning.code,
              lotWarning.factDigest,
            ),
          ],
        ],
      ]),
    }
    const bothDismissed: CaptureReviewContext = {
      ...lotDismissed,
      dispositions: new Map([
        ...lotDismissed.dispositions,
        [
          VECTOR_PART,
          [
            record(
              '83000000-0000-4000-8000-000000000083',
              VECTOR_PART,
              partWarning.code,
              partWarning.factDigest,
            ),
          ],
        ],
      ]),
    }
    const lotOnly = materialize(snapshot, [VECTOR_LOT_B], new Map(), lotDismissed)
    const both = materialize(snapshot, [VECTOR_LOT_B], new Map(), bothDismissed)
    const lotDigest = (material: typeof both) =>
      material.subjects.find((value) => value.subjectId === VECTOR_LOT_B)!.digest.toString('hex')

    assert.notStrictEqual(lotDigest(both), lotDigest(lotOnly))
    const lotStillDismissed = both.warnings.find((value) => value.code === 'no_supporting_evidence')
    assert.strictEqual(lotStillDismissed?.disposition?.id, '82000000-0000-4000-8000-000000000082')
  })
})
