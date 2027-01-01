import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { originalVersion } from '#test/support/media-inputs.ts'
import { evidenceVersion } from './media-plan.ts'
import { mediaPreview } from './media-preview.ts'

const LOT = testId('a', 1)
const photo = originalVersion(1)
const evidence = evidenceVersion(photo, [photo])
const capture = { lots: [{ id: LOT, label: 'Reel' }] } as unknown as CaptureSnapshotDto
const labels = new Map([[photo.evidenceId, 'Front']])

function plan(stockOperationKey = LOT) {
  const attachment = { ...evidence, artifactKey: 'artifact', stockOperationKey }
  return {
    version: 'bench-media-plan/1',
    attachments: [{ ...attachment, destination: 'stock_attachment' }],
    evidence: [evidence],
    mediaInputsDigest: 'digest',
  } as unknown as ExecutablePlan
}

describe('media-preview', () => {
  test('a stock plan has no media to show', () => {
    const stock = { version: 'bench-stock-plan/1' } as ExecutablePlan

    assert.deepEqual(mediaPreview(stock, capture, labels), {})
  })

  test('each attachment is shown with its lot, its file and the exact bytes', () => {
    const preview = mediaPreview(plan(), capture, labels)

    assert.include(preview.attachments![0], {
      artifact_key: 'artifact',
      lot_id: LOT,
      lot_label: 'Reel',
      evidence_label: 'Front',
      destination: 'stock_attachment',
      blob_sha256: photo.digest,
      original_sha256: photo.digest,
      byte_size: '512',
    })
    assert.strictEqual(preview.evidence![0]!.version_id, photo.versionId)
    assert.strictEqual(preview.media_inputs_sha256, 'digest')
  })

  test('an attachment whose lot or file has no retained label is not shown without it', () => {
    assert.throws(
      () => mediaPreview(plan(testId('a', 2)), capture, labels),
      'media_preview_context_missing',
    )
    assert.throws(() => mediaPreview(plan(), capture, new Map()), 'media_preview_context_missing')
  })
})
