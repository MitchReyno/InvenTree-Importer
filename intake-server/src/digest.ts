import { createHash, timingSafeEqual } from 'node:crypto'
import { DecodeError } from '@invimport/contracts/json'

const SHA256_BYTES = 32

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest()

export function verifyBytes(bytes: Buffer, expected: Buffer): void {
  if (expected.length !== SHA256_BYTES || !timingSafeEqual(sha256(bytes), expected)) {
    throw new DecodeError('retained_bytes_corrupt')
  }
}

/**
 * What `decode` makes of stored bytes. It may read nothing else, so whatever it throws means the
 * bytes can't be read, however deep the check that found it.
 */
export function decodeStored<T>(decode: () => T): T {
  try {
    return decode()
  } catch (error) {
    if (error instanceof DecodeError) {
      throw error
    }
    throw new DecodeError((error as Error).message, { cause: error })
  }
}
