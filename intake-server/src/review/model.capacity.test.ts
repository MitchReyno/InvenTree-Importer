import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import {
  EMPTY_REVIEW_CONTEXT,
  type CaptureReviewContext,
} from '#/capture/review-context.service.ts'
import { reviewVectorSnapshot, VECTOR_LOT_B } from '#test/support/review-vectors.ts'
import { materialize, MAX_REVIEW_BYTES, type LotStageInputs } from './model.ts'

describe('review capacity', () => {
  /** Capture refuses a snapshot over this many bytes (`capture.service.ts`). */
  const SNAPSHOT_LIMIT = 245760
  /** A Part image and the most stock images a selection holds (`MEDIA_STOCK_IMAGES_MAX`). */
  const IMAGES = 9
  /** The most lots one merge takes (`MAX_RESTRUCTURE_LOTS`). */
  const PREDECESSORS = 10
  /** More than one Part has parameters, as when a lot was matched to several in turn. */
  const FILLS = 300

  const fills = Array.from({ length: FILLS }, (_, index) => ({
    part_pk: String(1 + Math.floor(index / 100)),
    template_pk: String(1 + (index % 100)),
    value: '😀'.repeat(256),
  }))

  function size(value: unknown) {
    return Buffer.byteLength(canonicalRecord(value))
  }

  /** The vector batch, with batch-wide notes until its snapshot is as large as Capture allows. */
  function fullSnapshot(): CaptureSnapshotDto {
    const snapshot = structuredClone(reviewVectorSnapshot)
    const [template] = snapshot.notes
    // Batch-wide notes reach the lot's facts but don't support it, so its warning can be dismissed.
    snapshot.notes = []
    for (;;) {
      const empty = { ...template, id: randomUUID(), subject_id: null, text: '' }
      const room = SNAPSHOT_LIMIT - size({ ...snapshot, notes: [...snapshot.notes, empty] })
      if (room <= 0) {
        break
      }
      snapshot.notes.push({ ...empty, text: 'x'.repeat(Math.min(room, 8192)) })
    }
    validate('CaptureSnapshot', snapshot)
    assert.isAtMost(size(snapshot), SNAPSHOT_LIMIT)
    assert.isAbove(size(snapshot), SNAPSHOT_LIMIT - 512)
    return snapshot
  }

  function reviewOf(
    snapshot: CaptureSnapshotDto,
    stage: LotStageInputs,
    context: CaptureReviewContext = EMPTY_REVIEW_CONTEXT,
  ) {
    const material = materialize(
      snapshot,
      [VECTOR_LOT_B],
      new Map(),
      context,
      new Set(),
      null,
      new Map([[VECTOR_LOT_B, stage]]),
    )
    const review = material.subjects.find((subject) => subject.subjectId === VECTOR_LOT_B)!
    return { review, warnings: material.warnings.filter((item) => item.subjectId === VECTOR_LOT_B) }
  }

  // A stress case: it combines each part's most bytes, which no one real lot does.
  test('a lot with the most of every part fits the row and the reader at apply', () => {
    const snapshot = fullSnapshot()
    const stage: LotStageInputs = {
      images: Array.from({ length: IMAGES }, (_, index) => ({
        role: index === 0 ? ('part_image' as const) : ('stock_image' as const),
        evidence_id: randomUUID(),
        version_id: randomUUID(),
        recipe_sha256: 'a'.repeat(64),
      })),
      fills,
    }
    const predecessors = new Map([
      [VECTOR_LOT_B, Array.from({ length: PREDECESSORS }, () => randomUUID())],
    ])
    const raised = reviewOf(snapshot, stage, { ...EMPTY_REVIEW_CONTEXT, predecessors }).warnings
    assert.deepEqual(
      raised.map((warning) => warning.code),
      ['no_supporting_evidence'],
    )
    const dismissal = {
      id: randomUUID(),
      subjectId: VECTOR_LOT_B,
      code: 'no_supporting_evidence',
      dependencyDigest: raised[0].factDigest,
      // The longest reason, of characters JSON writes as six bytes each.
      reason: '\u0001'.repeat(1024),
      actorId: randomUUID(),
      createdAt: '2026-01-01T00:00:00.000Z',
    }

    const { review } = reviewOf(snapshot, stage, {
      ...EMPTY_REVIEW_CONTEXT,
      predecessors,
      dispositions: new Map([[VECTOR_LOT_B, [dismissal]]]),
    })

    const read = strictJson(review.bytes.toString('utf8')) as { dispositions: unknown[] }
    assert.lengthOf(read.dispositions, 1)
    assert.isAbove(review.bytes.length, SNAPSHOT_LIMIT)
    assert.isBelow(review.bytes.length, MAX_REVIEW_BYTES - 4096)
  })

  test('changing, adding or clearing a fill changes the review, however many there are', () => {
    const digest = (changed: LotStageInputs['fills']) =>
      reviewOf(reviewVectorSnapshot, { images: [], fills: changed }).review.digest.toString('hex')
    const [first, ...rest] = fills
    const variants = [
      fills,
      [{ ...first, value: '10k' }, ...rest],
      [{ ...first, part_pk: '9' }, ...rest],
      [{ ...first, template_pk: '999' }, ...rest],
      rest,
      [],
    ]

    assert.strictEqual(digest(fills), digest(structuredClone(fills)))
    assert.strictEqual(new Set(variants.map(digest)).size, variants.length)
  })
})
