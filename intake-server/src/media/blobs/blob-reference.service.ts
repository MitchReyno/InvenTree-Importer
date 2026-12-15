import { prepareMediaTransaction } from '#/media/transaction.ts'
import { insertBlob, selectBlobByteSize, selectBlobReferenced } from './blobs.repository.ts'
import type { PoolClient } from 'pg'
import type { RetainedBlob } from './blob-store.service.ts'

export function inspectMediaType(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    return 'image/jpeg'
  }
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png'
  }
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf'
  }
  return 'application/octet-stream'
}

export async function retainBlob(client: PoolClient, blob: RetainedBlob) {
  await prepareMediaTransaction(client)
  const digest = Buffer.from(blob.digest, 'hex')
  await insertBlob(client, digest, blob.size)
  const rows = await selectBlobByteSize(client, digest)
  if (rows[0]?.byteSize !== blob.size) {
    throw new Error('blob_metadata_conflict')
  }
}

/** Positive references, not an increment/decrement refcount. Caller holds digest GC lock. */
export async function blobReferenced(client: PoolClient, digest: string): Promise<boolean> {
  await prepareMediaTransaction(client)
  const result = await selectBlobReferenced(client, digest)
  return result.rows[0].referenced
}
