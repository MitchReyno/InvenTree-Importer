import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import type { MediaInputs } from '#/media/inputs.service.ts'
import type { ManualMaterial } from '#/review/model.ts'
import { croppedFrom, mediaInputs, originalVersion, selected } from '#test/support/media-inputs.ts'
import {
  evidenceVersion,
  mediaManifestDigest,
  retainedEvidence,
  selectedAttachments,
} from './media-plan.ts'

const LOT = testId('a', 1)
const OTHER = testId('a', 2)
const photo = originalVersion(1)
const crop = croppedFrom(photo, 2)
const other = originalVersion(3)

function material(inputs?: ReadonlyMap<string, MediaInputs>) {
  const effect = (lot: string) => ({
    lot_id: lot,
    contribution_key: lot.replace('a', 'f'),
    part_id: '9',
    location_id: '5',
    quantity: '10',
    barcode: `code ${lot}`,
  })
  return { effects: [effect(OTHER), effect(LOT)], mediaInputs: inputs } as unknown as ManualMaterial
}

describe('media-plan', () => {
  test('an original is its own authority; a crop names its original and its recipe', () => {
    assert.include(evidenceVersion(photo, [photo]), {
      versionId: photo.versionId,
      originalVersionId: photo.versionId,
      originalDigest: photo.digest,
      recipeDigest: null,
    })
    assert.include(evidenceVersion(crop, [photo, crop]), {
      versionId: crop.versionId,
      blobDigest: crop.digest,
      kind: 'derived',
      originalVersionId: photo.versionId,
      originalDigest: photo.digest,
      recipeDigest: sha256(canonicalMedia(crop.recipe)).toString('hex'),
    })
  })

  test('a crop whose original is missing, or a file of another type, is refused', () => {
    assert.throws(() => evidenceVersion(crop, [crop]), 'media_original_authority_missing')
    const chained = { ...photo, kind: 'derived' as const }
    assert.throws(() => evidenceVersion(crop, [chained, crop]), 'media_original_authority_missing')
    const unknown = originalVersion(4, 'application/octet-stream')
    assert.throws(() => evidenceVersion(unknown, [unknown]), 'unsupported_media_evidence_type')
  })

  test('evidence shared by subjects is kept once, in version order', () => {
    const inputs = new Map([
      [LOT, mediaInputs(LOT, [photo, crop])],
      [OTHER, mediaInputs(OTHER, [photo])],
    ])

    assert.deepEqual(
      retainedEvidence(inputs, [other]).map((item) => item.versionId),
      [photo, crop, other].map((item) => item.versionId),
    )
  })

  test('two accounts of one version are refused', () => {
    const inputs = new Map([[LOT, mediaInputs(LOT, [photo])]])
    const changed = { ...photo, byteSize: '513' }

    assert.throws(() => retainedEvidence(inputs, [changed]), 'conflicting_media_version_authority')
  })

  test("each lot's selected file becomes its stock attachment, ordered by artifact", () => {
    const inputs = new Map([
      [LOT, mediaInputs(LOT, [photo, crop], [selected(2, LOT, crop)])],
      [OTHER, mediaInputs(OTHER, [other], [selected(1, OTHER, other)])],
    ])
    const attachments = selectedAttachments(material(inputs), retainedEvidence(inputs))

    assert.deepEqual(
      attachments.map((item) => [item.artifactKey, item.stockOperationKey, item.versionId]),
      [
        [testId('e', 1), OTHER, other.versionId],
        [testId('e', 2), LOT, crop.versionId],
      ],
    )
    assert.throws(
      () => selectedAttachments(material(inputs), []),
      'selected_media_authority_missing',
    )
  })

  test('a declined file is not attached', () => {
    const declined = { ...selected(1, LOT, photo), mode: 'declined' as const, version_id: null }
    const inputs = new Map([[LOT, mediaInputs(LOT, [photo], [declined])]])

    assert.deepEqual(selectedAttachments(material(inputs), retainedEvidence(inputs)), [])
  })

  test('the manifest digest ignores the order subjects were read in, not their content', () => {
    const lot = mediaInputs(LOT, [photo])
    const second = mediaInputs(OTHER, [other])
    const digest = mediaManifestDigest(new Map([[LOT, lot]]))

    assert.strictEqual(
      mediaManifestDigest(
        new Map([
          [LOT, lot],
          [OTHER, second],
        ]),
      ),
      mediaManifestDigest(
        new Map([
          [OTHER, second],
          [LOT, lot],
        ]),
      ),
    )
    assert.notStrictEqual(digest, mediaManifestDigest(new Map([[OTHER, second]])))
    assert.notStrictEqual(digest, mediaManifestDigest(new Map([[LOT, mediaInputs(LOT, [other])]])))
  })
})
