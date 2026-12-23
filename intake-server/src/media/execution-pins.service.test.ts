import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import { requireApprovedMediaPins, retainApprovedMediaPins } from './execution-pins.service.ts'
import type { RetainedVersion } from './pins.repository.ts'

const APPROVAL = testId('f', 1)
const photo = originalVersion(1)
const crop = croppedFrom(photo, 2)
const RECIPE = sha256('recipe')

const evidence = (version: typeof photo): MediaPlanEvidence => ({
  versionId: version.versionId,
  evidenceId: version.evidenceId,
  blobDigest: version.digest,
  byteSize: version.byteSize,
  mediaType: 'image/png',
  kind: version.kind,
  originalVersionId: photo.versionId,
  originalDigest: photo.digest,
  recipeDigest: version.recipe && RECIPE.toString('hex'),
})
const plan = {
  sourceId: testId('a', 1),
  targetId: testId('a', 2),
  contextId: testId('a', 3),
  originalSourceKey: 'source',
  evidence: [evidence(photo), evidence(crop)],
}
const retained = (
  version: typeof photo,
  values: Partial<RetainedVersion> = {},
): RetainedVersion => ({
  id: version.versionId,
  evidence_id: version.evidenceId,
  kind: version.kind,
  blob_digest: Buffer.from(version.digest, 'hex'),
  byte_size: version.byteSize,
  media_type: version.mediaType,
  source_version_id: version.recipe && photo.versionId,
  recipe_digest: version.recipe && RECIPE,
  ...values,
})

const pinned = (...rows: RetainedVersion[]) =>
  requireApprovedMediaPins(
    fakePool([{ match: 'media_approval_pin', reply: () => rows }]).pool as unknown as PoolClient,
    APPROVAL,
    plan,
  )

describe('execution-pins.service', () => {
  test('an approval pins every version of its plan', async () => {
    const pins: (readonly unknown[])[] = []
    const { pool } = fakePool([
      {
        match: 'INSERT INTO public.media_approval_pin',
        reply: (values) => {
          pins.push(values)
          return []
        },
      },
    ])

    await retainApprovedMediaPins(pool as unknown as PoolClient, APPROVAL, testId('b', 1), plan)

    assert.deepEqual(
      pins,
      [photo, crop].map((version) => [
        APPROVAL,
        testId('b', 1),
        plan.sourceId,
        plan.targetId,
        plan.originalSourceKey,
        version.versionId,
        Buffer.from(version.digest, 'hex'),
      ]),
    )
  })

  test('the pins of an approval stand while every version is as approved', async () => {
    await pinned(retained(crop), retained(photo))
  })

  test('a missing pin is lost authority', async () => {
    await expect(pinned(retained(photo))).rejects.toThrow('approved_media_pin_missing')
    await expect(pinned(retained(photo), retained(crop, { id: testId('c', 9) }))).rejects.toThrow(
      'approved_media_pin_changed',
    )
  })

  test('a version that differs in any fact is not the one approved', async () => {
    for (const change of [
      { evidence_id: testId('d', 9) },
      { kind: 'original' },
      { blob_digest: sha256('other') },
      { byte_size: '513' },
      { media_type: 'image/jpeg' },
      { recipe_digest: null },
      { recipe_digest: sha256('other') },
      { source_version_id: null },
    ]) {
      await expect(pinned(retained(photo), retained(crop, change))).rejects.toThrow(
        'approved_media_pin_changed',
      )
    }
  })
})
