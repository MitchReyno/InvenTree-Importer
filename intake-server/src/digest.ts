import { createHash, timingSafeEqual } from 'node:crypto'
import { DecodeError } from '@invimport/contracts/json'

const SHA256_BYTES = 32

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest()

export function verifyBytes(bytes: Buffer, expected: Buffer): void {
  if (expected.length !== SHA256_BYTES || !timingSafeEqual(sha256(bytes), expected)) {
    throw new DecodeError('retained_bytes_corrupt')
  }
}
