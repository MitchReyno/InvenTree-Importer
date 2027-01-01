import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import {
  fullDocumentArtifactKey,
  partDestinationKey,
  partTransferEffects,
  partTransferKey,
  type PartTransfer,
} from './part-attachment-plan.ts'

const version = {
  versionId: testId('c', 1),
  blobDigest: 'a'.repeat(64),
  byteSize: '10',
  mediaType: 'application/pdf',
} as PartTransfer['version']

const transfer: PartTransfer = {
  artifactKey: testId('e', 1),
  partSubjectId: testId('a', 1),
  destinationKey: 'existing:9',
  part: '9',
  partOperationKey: null,
  version,
  prior: null,
}

describe('part-attachment-plan', () => {
  test('one file on one Part keeps its key whichever selection sent it', () => {
    assert.strictEqual(
      partTransferKey(transfer),
      partTransferKey({ ...transfer, artifactKey: testId('e', 2) } as PartTransfer),
    )
    const keys = [
      transfer,
      { ...transfer, destinationKey: 'existing:8' },
      { ...transfer, partSubjectId: testId('a', 2) },
      { ...transfer, version: { ...version, versionId: testId('c', 2) } },
      { ...transfer, version: { ...version, blobDigest: 'b'.repeat(64) } },
    ].map(partTransferKey)
    assert.strictEqual(new Set(keys).size, keys.length)
  })

  test('a transfer waits for the Part it needs created; one already made is not sent', () => {
    const created = { ...transfer, part: null, partOperationKey: testId('f', 1) }
    const prior = {
      runId: testId('b', 1),
      operationKey: 'op',
      intentId: testId('b', 2),
      pk: '77',
      artifactKey: testId('e', 1),
    }
    const effects = partTransferEffects([transfer, created, { ...transfer, prior }])

    assert.deepEqual(
      effects.map((effect) => [effect.kind, effect.dependencies]),
      [
        ['part_attachment', []],
        ['part_attachment', [testId('f', 1)]],
      ],
    )
    assert.deepEqual(effects[0]!.input, {
      artifact_key: transfer.artifactKey,
      version_id: version.versionId,
      blob_sha256: version.blobDigest,
      byte_size: '10',
      media_type: 'application/pdf',
      destination_key: 'existing:9',
    })
  })

  test('a comment is sent only where the plan gives one, and never changes which upload it is', () => {
    const comments = [undefined, null, DATASHEET_COMMENT].map((comment) => {
      const [effect] = partTransferEffects([{ ...transfer, comment }])
      return effect!.input.comment
    })
    assert.deepEqual(comments, [undefined, undefined, DATASHEET_COMMENT])
    // It never names the upload, so the same file under another comment is still the same one.
    const commented = { ...transfer, comment: DATASHEET_COMMENT }
    assert.strictEqual(partTransferKey(commented), partTransferKey(transfer))
    const whole = fullDocumentArtifactKey(transfer.artifactKey)
    assert.notStrictEqual(whole, transfer.artifactKey)
    assert.strictEqual(whole, fullDocumentArtifactKey(transfer.artifactKey))
  })

  test('a created Part is named by its specification and an existing one by its PK', () => {
    const binding = { specDigest: 'digest' } as PartBinding

    assert.strictEqual(partDestinationKey('subject', null, binding), 'created:subject:digest')
    assert.strictEqual(partDestinationKey('subject', '9', undefined), 'existing:9')
    assert.throws(
      () => partDestinationKey('subject', null, undefined),
      'part_attachment_destination_missing',
    )
  })
})
