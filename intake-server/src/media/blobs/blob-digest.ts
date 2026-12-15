import { createHash } from 'node:crypto'

const DIGEST = /^[a-f0-9]{64}$/

export function checkedDigest(digest: string) {
  if (digest.length !== 64 || !DIGEST.test(digest)) {
    throw new Error('invalid_blob_digest')
  }
  return digest
}

export function digestLockKey(digest: string) {
  return createHash('sha256')
    .update(`bench-intake-blob/1:${checkedDigest(digest)}`)
    .digest()
    .readBigInt64BE()
}

/** PostgreSQL exposes a bigint advisory key as two unsigned OID coordinates. */
export function blobLockCoordinates(digest: string) {
  const key = BigInt.asUintN(64, digestLockKey(digest))
  return {
    classId: (key >> 32n).toString(),
    objectId: (key & 0xffffffffn).toString(),
  }
}
