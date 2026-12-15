import type { PoolClient } from 'pg'

import { digestLockKey } from './blob-digest.ts'
import { lockBlobKey, tryLockBlobKey } from './blobs.repository.ts'

/** Publication and GC retain this transaction lock through their DB decision. */
export async function lockBlob(client: PoolClient, digest: string) {
  await lockBlobKey(client, digestLockKey(digest).toString())
}

/** Takes the blob's lock only if it is free now; see `lockBlob`. */
export function tryLockBlob(client: PoolClient, digest: string) {
  return tryLockBlobKey(client, digestLockKey(digest).toString())
}
