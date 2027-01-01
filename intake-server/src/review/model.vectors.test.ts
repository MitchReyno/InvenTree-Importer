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
      selection: '02b28676db3348435ca0f7c691b31c2658d29e2a2e43d14c79ae13829b3e1849',
      digest: {
        [VECTOR_PART]: '7b60d6bfabaf63e380bbdf6ead4c70b459ac9ec2bd0d3349d2a19e222e719cb7',
        [VECTOR_LOT_A]: '3dafc248d8f8d691d46e102ba298b1ad4f22521d5ce77b8c84947986a9fe364d',
        [VECTOR_LOT_B]: '63c578a76ad4b6f1dd8d6d3e6a054cc3525ee8ce7bf279f5ab86e8a85e9d4527',
      },
      fact: {
        [VECTOR_PART]: 'b474ceea42a7da0b671e60fed314f1fddff9ce239f31849945c2b4ee2b5ca257',
        [VECTOR_LOT_A]: '44f22d4251be78831e6b328af51e69528d92e3858b652dbd9ba95df1112e9d21',
        [VECTOR_LOT_B]: 'a760f712a03dde3f433251df5a01f904077f9edc107708d9e66dd201b007617f',
      },
    },
    withMedia: {
      selection: '5b891599221fc9dc698ee0d09a75f3c56125a0d57666fc50473b24dff2271f6e',
      digest: {
        [VECTOR_PART]: '3b4d9de97cbd5c82ca7c7d9634f0b99efd2468c5220cb657d78a5b6985ed0422',
        [VECTOR_LOT_A]: '2c8599246dfb064c2b10bd3412e3fbd2b3fbef7f15d1e151b850f89dc9e195bb',
        [VECTOR_LOT_B]: 'ff45080a822896d558885bada717564c506a7af79410a549c73043ee4c728734',
      },
      fact: {
        [VECTOR_PART]: '2d3d242c2dfa464ef9c4ae39b6922cfe34304c6a56ba4d75164866c7afc9f86a',
        [VECTOR_LOT_A]: '6a7ba753e8cad759d52c0eeffc967513d8d86fcd582c24b1aad8ee8c8e99c11c',
        [VECTOR_LOT_B]: '7b831bc42423c5aa32db2b2cf59b4000dc5a6d6e8f0165989031cc3b4fc16f2f',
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
