import { assert, describe, test } from 'vitest'
import { blobLockCoordinates, checkedDigest, digestLockKey } from './blob-digest.ts'

const digest = (index: number) => index.toString(16).padStart(64, '0')

describe('blob-digest', () => {
  test('only a lower-case SHA-256 in hex names a blob', () => {
    assert.strictEqual(checkedDigest(digest(1)), digest(1))
    for (const value of ['', 'A'.repeat(64), 'a'.repeat(63), `${'a'.repeat(64)}\n`, '../a']) {
      assert.throws(() => checkedDigest(value), 'invalid_blob_digest')
      assert.throws(() => digestLockKey(value), 'invalid_blob_digest')
    }
  })

  test("a lock's two coordinates are the halves PostgreSQL shows of its key, for either sign", () => {
    const keys = Array.from({ length: 16 }, (_, index) => digestLockKey(digest(index)))
    assert.isTrue(keys.some((key) => key < 0n) && keys.some((key) => key > 0n))

    for (const [index, key] of keys.entries()) {
      const { classId, objectId } = blobLockCoordinates(digest(index))
      const joined = BigInt.asIntN(64, (BigInt(classId) << 32n) | BigInt(objectId))

      assert.strictEqual(joined, key)
      assert.isTrue(BigInt(classId) >= 0n && BigInt(objectId) >= 0n)
    }
    assert.strictEqual(new Set(keys).size, keys.length)
  })
})
