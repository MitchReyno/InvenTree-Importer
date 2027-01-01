import { prepareMediaTransaction } from './transaction.ts'
import type { PoolClient } from 'pg'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import {
  incrementMediaRevision,
  insertMediaBatch,
  lockMediaBatchRow,
  lockMediaRevisionKey,
  tryLockMediaRevisionKey,
} from './batches.repository.ts'
import { countBatchEvidence } from './evidence.repository.ts'

/** Shared media publishers/readers serialize without granting decoders mutable draft rights. */
export async function lockMediaRevision(client: PoolClient, batchId: string) {
  await lockMediaRevisionKey(client, batchId)
}

/**
 * Takes the media revision lock only if it is free now, for background work that skips a batch
 * being edited rather than waiting for it.
 */
export function tryLockMediaRevision(client: PoolClient, batchId: string) {
  return tryLockMediaRevisionKey(client, batchId)
}

/**
 * Domain lock order: authorized capture batch, media revision, sorted blob digests, stream. A
 * command that depends on nothing it could overwrite passes no expected revision.
 */
export async function lockMediaBatch(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  expectedRevision: string | null,
) {
  await prepareMediaTransaction(client)
  const capture = await captureInTransaction(client, binding, batchId, true)
  if (capture.snapshot.archived) {
    fail('batch_archived', 409)
  }
  await lockMediaRevision(client, batchId)
  await insertMediaBatch(client, batchId)
  const current = await lockMediaBatchRow(client, batchId)
  if (expectedRevision !== null && current[0].revision.toString() !== expectedRevision) {
    fail('revision_conflict', 412)
  }
  return capture
}

export async function advanceMediaRevision(client: PoolClient, batchId: string) {
  await incrementMediaRevision(client, batchId)
}

export async function requireUploadCapacity(client: PoolClient, batchId: string) {
  const rows = await countBatchEvidence(client, batchId)
  if (rows[0].count >= 200) {
    fail('media_capacity', 409)
  }
}
