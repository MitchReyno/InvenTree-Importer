import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import {
  attachmentOperations,
  decodeExecutablePlan,
  encodeExecutablePlan,
  type ExecutablePlan,
  type MediaPlan,
  type MediaPlanEvidence,
} from './media-plan.ts'
import { contributionBarcode, encodePlan, type StockPlan } from './plan.ts'

const SOURCE = testId('b', 1)
const LINES = [testId('a', 1), testId('a', 2)] as const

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

const stock: StockPlan = {
  version: 'bench-stock-plan/1',
  deploymentId: testId('b', 2),
  targetId: testId('b', 3),
  contextId: testId('b', 4),
  epoch: testId('b', 5),
  build: 'bench-stock/1',
  continuity: 'kept',
  capability: 'owned-fake-stock/1',
  sourceId: SOURCE,
  originalSourceKey: SOURCE,
  operations: LINES.map((operationKey, index) => {
    const contributionKey = testId('f', index)
    return {
      operationKey,
      contributionKey,
      part: '9',
      location: null,
      quantity: '10',
      barcode: contributionBarcode(SOURCE, contributionKey),
    }
  }),
}

const attach = (index: number, line: string, version: MediaPlanEvidence) => ({
  ...version,
  artifactKey: testId('e', index),
  stockOperationKey: line,
  destination: 'stock_attachment' as const,
})

function media(fields: Partial<Record<keyof MediaPlan, unknown>> = {}) {
  return {
    ...stock,
    version: 'bench-media-plan/1',
    build: 'bench-media/1',
    capability: 'owned-fake-media/1',
    attachments: [attach(1, LINES[0], crop)],
    mediaInputsDigest: 'd'.repeat(64),
    evidence: [original, crop],
    ...fields,
  } as unknown as MediaPlan
}

/** Decodes a plan's bytes under their own digest. */
function decode(plan: unknown) {
  const bytes = Buffer.from(canonical(plan))
  return decodeExecutablePlan(bytes, sha256(bytes))
}

describe('media-plan', () => {
  test('a media plan reads back exactly, and its attachments are sent', () => {
    const plan = media()
    const { bytes, digest } = encodeExecutablePlan(plan)

    assert.deepEqual(decodeExecutablePlan(bytes, digest), plan)
    assert.deepEqual(attachmentOperations(plan), plan.attachments)
  })

  test('an extract of a PDF is derived evidence like a crop', () => {
    const document = { ...original, mediaType: 'application/pdf' as const }
    const extract = { ...crop, mediaType: 'application/pdf' as const }
    const plan = media({
      attachments: [attach(1, LINES[0], extract)],
      evidence: [document, extract],
    })
    const { bytes, digest } = encodeExecutablePlan(plan)

    assert.deepEqual(decodeExecutablePlan(bytes, digest), plan)
  })

  test('a stock plan keeps its own bytes and sends no attachment', () => {
    const { bytes, digest } = encodeExecutablePlan(stock)

    assert.isTrue(bytes.equals(encodePlan(stock).bytes))
    assert.deepEqual(decodeExecutablePlan(bytes, digest), stock)
    assert.deepEqual(attachmentOperations(stock), [])
    const fourth = { version: 'bench-effects-plan/4', attachments: [{}] }
    assert.deepEqual(attachmentOperations(fourth as unknown as ExecutablePlan), [])
  })

  test('bytes under another digest, or in another order, are refused', () => {
    const plan = media()
    const reordered = Buffer.from(JSON.stringify(plan))

    assert.throws(
      () => decodeExecutablePlan(Buffer.from(canonical(plan)), sha256('other')),
      'retained_bytes_corrupt',
    )
    assert.throws(
      () => decodeExecutablePlan(reordered, sha256(reordered)),
      'unsupported_media_plan',
    )
  })

  test('another version, build, capability or key is not a media plan', () => {
    for (const [fields, code] of [
      [{ version: 'bench-media-plan/2' }, 'unsupported_media_plan'],
      [{ build: 'bench-stock/1' }, 'unsupported_media_plan'],
      [{ capability: 'owned-fake-stock/1' }, 'unsupported_media_plan'],
      [{ extra: 'x' }, 'invalid_media_plan'],
      [{ mediaInputsDigest: 'x' }, 'invalid_media_plan_digest'],
      [{ operations: [] }, 'invalid_stock_scope'],
    ] as const) {
      assert.throws(() => decode(media(fields as object)), code)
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
    ] as const) {
      assert.throws(
        () => decode(media({ evidence: [version], attachments: [] })),
        code,
        undefined,
        JSON.stringify(version),
      )
    }
  })

  test('a crop needs its own original among the evidence', () => {
    const foreign = { ...original, evidenceId: testId('d', 9) }
    const other = { ...original, blobDigest: 'e'.repeat(64), originalDigest: 'e'.repeat(64) }

    for (const evidence of [[crop], [foreign, crop], [other, crop]]) {
      assert.throws(
        () => decode(media({ evidence, attachments: [] })),
        'media_original_authority_missing',
      )
    }
    assert.throws(
      () => decode(media({ evidence: [original, original], attachments: [] })),
      'duplicate_media_evidence',
    )
  })

  test('evidence is bounded in number and total size', () => {
    const many = (count: number, byteSize: string) =>
      Array.from({ length: count }, (_, index) => {
        const versionId = testId('c', index + 1)
        return { ...original, versionId, originalVersionId: versionId, byteSize }
      })
    const plan = (evidence: MediaPlanEvidence[]) => decode(media({ evidence, attachments: [] }))

    assert.throws(() => plan(many(65, '1')), 'invalid_media_evidence_scope')
    // Thirteen files of 20 MiB are 260 MiB, past the 256 MiB total.
    assert.throws(() => plan(many(13, '20971520')), 'media_plan_byte_limit')
    assert.doesNotThrow(() => plan(many(12, '20971520')))
  })

  test('an attachment must be one retained file for one line of the plan', () => {
    const first = attach(1, LINES[0], crop)
    for (const [attachments, code] of [
      [[{ ...first, stockOperationKey: testId('a', 9) }], 'attachment_destination_not_selected'],
      [[{ ...first, destination: 'part_attachment' }], 'invalid_attachment_effect'],
      [[{ ...first, byteSize: '513' }], 'attachment_evidence_binding_mismatch'],
      [[{ ...first, versionId: testId('c', 9) }], 'attachment_evidence_binding_mismatch'],
      [[first, attach(2, LINES[0], original)], 'duplicate_attachment_scope'],
      [[first, attach(1, LINES[1], original)], 'duplicate_attachment_scope'],
      [[first, first, first], 'invalid_attachment_scope'],
    ] as const) {
      assert.throws(() => decode(media({ attachments })), code)
    }
    assert.doesNotThrow(() =>
      decode(media({ attachments: [first, attach(2, LINES[1], original)] })),
    )
  })
})
