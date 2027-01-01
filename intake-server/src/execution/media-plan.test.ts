import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { validateEvidence, type MediaPlanEvidence } from './media-plan.ts'

const original: MediaPlanEvidence = {
  versionId: testId('c', 1),
  evidenceId: testId('d', 1),
  blobDigest: 'a'.repeat(64),
  byteSize: '512',
  mediaType: 'image/jpeg',
  kind: 'original',
  originalVersionId: testId('c', 1),
  originalDigest: 'a'.repeat(64),
  recipeDigest: null,
}
const crop: MediaPlanEvidence = {
  ...original,
  versionId: testId('c', 2),
  blobDigest: 'b'.repeat(64),
  mediaType: 'image/png',
  kind: 'derived',
  recipeDigest: 'c'.repeat(64),
}

describe('media-plan', () => {
  test('an original, a crop of it and pages cut from a PDF can be attached', () => {
    for (const version of [
      original,
      crop,
      { ...original, mediaType: 'application/pdf' },
      { ...crop, mediaType: 'application/pdf' },
    ]) {
      assert.deepEqual<unknown>(validateEvidence(version), version)
    }
  })

  test('each file must be a kind and size that can be attached', () => {
    for (const [version, code] of [
      [{ ...original, mediaType: 'image/gif' }, 'unsupported_attachment_type'],
      [{ ...original, byteSize: '20971521' }, 'invalid_media_plan_size'],
      [{ ...original, byteSize: '0' }, 'invalid_media_plan_size'],
      [{ ...original, recipeDigest: 'c'.repeat(64) }, 'invalid_original_attachment'],
      [{ ...original, originalDigest: 'b'.repeat(64) }, 'invalid_original_attachment'],
      [{ ...crop, mediaType: 'image/jpeg' }, 'invalid_derived_attachment'],
      [{ ...crop, recipeDigest: null }, 'invalid_media_plan_digest'],
      [{ ...crop, kind: 'other' }, 'unsupported_attachment_kind'],
      [{ ...original, blobDigest: 'A'.repeat(64) }, 'invalid_media_plan_digest'],
      [{ ...original, extra: 'x' }, 'invalid_media_plan'],
      [null, 'invalid_media_plan'],
    ] as const) {
      assert.throws(() => validateEvidence(version), code, undefined, JSON.stringify(version))
    }
  })
})
