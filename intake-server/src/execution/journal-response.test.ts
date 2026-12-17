import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { journalResponse } from '#/execution/journal-response.ts'

describe('journal-response', () => {
  test('keeps a body of up to 64 KiB with its digest and size', () => {
    const bytes = Buffer.alloc(65536, 1)
    assert.deepEqual(journalResponse(bytes), {
      responseBytes: bytes,
      responseDigest: sha256(bytes),
      responseSize: 65536n,
    })
  })

  test('keeps only the digest and size of a larger body', () => {
    const bytes = Buffer.alloc(65537, 1)
    assert.deepEqual(journalResponse(bytes), {
      responseBytes: null,
      responseDigest: sha256(bytes),
      responseSize: 65537n,
    })
  })

  test('keeps nothing when no body arrived', () => {
    assert.deepEqual(journalResponse(null), {
      responseBytes: null,
      responseDigest: null,
      responseSize: null,
    })
  })
})
