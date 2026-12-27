import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { validate, type MediaReceiptDto } from '@invimport/contracts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { type CaptureBinding } from '#/capture/model.ts'
import { idempotentMedia } from './encoding.service.ts'
import { insertEvidence, insertVersion } from './evidence.repository.ts'
import { insertDecodeCommand } from './decode.repository.ts'
import { BlobStore } from './blobs/blob-store.service.ts'
import { mediaRemovalImpact, operatorMediaSnapshot } from './read.service.ts'
import { inspectMediaType, retainBlob } from './blobs/blob-reference.service.ts'
import { advanceMediaRevision, lockMediaBatch, requireUploadCapacity } from './batches.service.ts'

export const DECODER_BUILD = 'bench-media-decoder/1'

/**
 * Keeps a new original and queues its decode, under the batch's media lock. `source` is where a
 * fetched file came from.
 */
export async function retainOriginal(
  client: PoolClient,
  binding: CaptureBinding,
  store: BlobStore,
  streamId: string,
  file: {
    batchId: string
    label: string
    bytes: Buffer
    source?: { sourceUrl: string; fetchedAt: Date }
  },
) {
  const { batchId, label, source } = file
  const blob = await store.publish(client, file.bytes)
  await retainBlob(client, blob)
  const evidenceId = randomUUID()
  const versionId = randomUUID()
  const mediaType = inspectMediaType(file.bytes)
  await insertEvidence(client, {
    id: evidenceId,
    batchId,
    label,
    actorId: binding.actorId,
    ...source,
  })
  await insertVersion(client, {
    id: versionId,
    batchId,
    evidenceId,
    kind: 'original',
    blobDigest: Buffer.from(blob.digest, 'hex'),
    mediaType,
    actorId: binding.actorId,
  })
  await insertDecodeCommand(client, { id: randomUUID(), batchId, versionId, build: DECODER_BUILD })
  await advanceMediaRevision(client, batchId)
  const receipt: MediaReceiptDto = {
    status: 'retained',
    batch_id: batchId,
    evidence_id: evidenceId,
    version: {
      id: versionId,
      evidence_id: evidenceId,
      kind: 'original',
      digest: blob.digest,
      byte_size: blob.size,
      media_type: mediaType,
      state: 'queued',
      decoder_build: null,
      recipe: null,
      pages: [],
    },
  }
  await appendEvent(client, streamId, 'media_retained', {
    batch_id: batchId,
    evidence_id: evidenceId,
    version_id: versionId,
  })
  validate('MediaReceipt', receipt)
  return receipt
}

export function mediaService(pool: Pool, binding: CaptureBinding, store: BlobStore) {
  return {
    snapshot(batchId: string) {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        return operatorMediaSnapshot(client, binding, batchId)
      })
    },
    removalImpact(batchId: string, evidenceIds: readonly string[]) {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        return mediaRemovalImpact(client, binding, batchId, evidenceIds)
      })
    },
    async upload(
      batchId: string,
      key: string,
      expectedRevision: string,
      label: string,
      bytes: Buffer,
    ) {
      return transaction(pool, (client) =>
        idempotentMedia(
          client,
          {
            actorId: binding.actorId,
            action: 'media_upload',
            resourceKey: `${binding.targetId}:${binding.targetContextId}:${batchId}`,
            key,
          },
          {
            expected_revision: expectedRevision,
            label,
            digest: sha256(bytes).toString('hex'),
          },
          async () => {
            const capture = await lockMediaBatch(client, binding, batchId, expectedRevision)
            await requireUploadCapacity(client, batchId)
            return retainOriginal(client, binding, store, capture.streamId, {
              batchId,
              label,
              bytes,
            })
          },
        ),
      )
    },
  }
}
