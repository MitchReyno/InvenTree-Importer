import { sha256 } from '#/digest.ts'

// A journal keeps a response body up to 64 KiB, and the digest and size of every body.
export function journalResponse(bytes: Buffer | null) {
  return {
    responseBytes: bytes && bytes.length <= 65536 ? bytes : null,
    responseDigest: bytes ? sha256(bytes) : null,
    responseSize: bytes ? BigInt(bytes.length) : null,
  }
}

export type JournalResponse = ReturnType<typeof journalResponse>
