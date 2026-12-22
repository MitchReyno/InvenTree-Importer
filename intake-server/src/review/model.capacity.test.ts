import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import { EMPTY_REVIEW_CONTEXT } from '#/capture/review-context.service.ts'
import { reviewVectorSnapshot, VECTOR_LOT_A, VECTOR_LOT_B } from '#test/support/review-vectors.ts'
import { materialize, MAX_REVIEW_BYTES, type LotStageInputs } from './model.ts'

describe('review capacity', () => {
  /** Capture refuses a snapshot over this many bytes (`capture.service.ts`). */
  const SNAPSHOT_LIMIT = 245760
  /** The most missing entries a Match candidate lists (`contracts/src/match.ts`). */
  const FILLS = 104
  /** A Part image and the most stock images a lot's selection holds. */
  const IMAGES = 9

  function size(value: unknown) {
    return Buffer.byteLength(canonicalRecord(value))
  }

  /** The vector batch, with notes on one lot until its snapshot is as large as Capture allows. */
  function fullSnapshot(): CaptureSnapshotDto {
    const snapshot = structuredClone(reviewVectorSnapshot)
    const template = snapshot.notes.find((note) => note.subject_id === VECTOR_LOT_B)!
    for (;;) {
      const empty = { ...template, id: randomUUID(), text: '' }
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

  test('a full batch’s lot with every fill and image fits the review limit', () => {
    const stage: LotStageInputs = {
      images: Array.from({ length: IMAGES }, (_, index) => ({
        role: index === 0 ? ('part_image' as const) : ('stock_image' as const),
        evidence_id: randomUUID(),
        version_id: randomUUID(),
        recipe_sha256: 'a'.repeat(64),
      })),
      fills: Array.from({ length: FILLS }, (_, index) => ({
        part_pk: '9223372036854775807',
        template_pk: `${9223372036854770000n + BigInt(index)}`,
        value: '😀'.repeat(256),
      })),
    }
    const context = {
      ...EMPTY_REVIEW_CONTEXT,
      predecessors: new Map([[VECTOR_LOT_B, Array.from({ length: 99 }, () => randomUUID())]]),
    }

    const material = materialize(
      fullSnapshot(),
      [VECTOR_LOT_B],
      new Map([[VECTOR_LOT_B, 'b'.repeat(64)]]),
      context,
      new Set([VECTOR_LOT_A]),
      null,
      new Map([[VECTOR_LOT_B, stage]]),
    )

    const review = material.subjects.find((subject) => subject.subjectId === VECTOR_LOT_B)!
    // Well past the snapshot's own limit, with room left for a dismissal's reason (4 KiB).
    assert.isAbove(review.bytes.length, SNAPSHOT_LIMIT + 100 * 1024)
    assert.isBelow(review.bytes.length, MAX_REVIEW_BYTES - 8 * 1024)
    assert.doesNotThrow(() => strictJson(review.bytes.toString('utf8'), MAX_REVIEW_BYTES))
  })
})
