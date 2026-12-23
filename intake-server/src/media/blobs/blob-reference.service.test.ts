import type { PoolClient } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { blobReferenced, inspectMediaType, retainBlob } from './blob-reference.service.ts'

const DIGEST = 'a1'.repeat(32)

/** A database holding the blob with this size, whose references are `referenced`. */
function database({ size, referenced }: { size?: string; referenced?: boolean }) {
  const { pool } = fakePool([
    { match: 'SET LOCAL search_path', reply: () => [] },
    { match: 'AS referenced', reply: () => [{ referenced }] },
    { match: 'insert into "media_blob"', reply: () => [] },
    { match: 'from "media_blob"', reply: () => (size === undefined ? [] : [[size]]) },
  ])
  return pool as unknown as PoolClient
}

describe('blob-reference.service', () => {
  test('a type is read from the first bytes, never from a name', () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])

    assert.strictEqual(inspectMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
    assert.strictEqual(inspectMediaType(png), 'image/png')
    assert.strictEqual(inspectMediaType(Buffer.from('%PDF-1.7')), 'application/pdf')
    for (const other of [Buffer.alloc(0), png.subarray(0, 7), Buffer.from(' %PDF-1.7')]) {
      assert.strictEqual(inspectMediaType(other), 'application/octet-stream')
    }
  })

  test('a blob already recorded with another size is a conflict', async () => {
    await retainBlob(database({ size: '512' }), { digest: DIGEST, size: '512' })
    for (const size of ['513', undefined]) {
      await expect(retainBlob(database({ size }), { digest: DIGEST, size: '512' })).rejects.toThrow(
        'blob_metadata_conflict',
      )
    }
  })

  test('a blob is referenced as the database says', async () => {
    assert.isTrue(await blobReferenced(database({ referenced: true }), DIGEST))
    assert.isFalse(await blobReferenced(database({ referenced: false }), DIGEST))
  })
})
