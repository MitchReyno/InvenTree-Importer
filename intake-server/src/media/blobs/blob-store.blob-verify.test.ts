import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlobCorruptError, BlobStore } from './blob-store.service.ts'

useSystemClock()

describe('blob-store.blob-verify', () => {
  test('BlobStore.verify reuses stat-identical verification and catches corruption, removal and mode changes', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'intake-blob-verify-')))
    try {
      const root = join(dir, 'store')
      const store = await BlobStore.initialize(root, randomUUID())
      const bytes = Buffer.from('synthetic-preview-image-bytes')
      const digest = createHash('sha256').update(bytes).digest('hex')
      const bucket = join(root, 'objects', digest.slice(0, 2))
      const filePath = join(bucket, digest)
      await mkdir(bucket, { mode: 0o700, recursive: true })
      await writeFile(filePath, bytes, { mode: 0o600 })

      // First verify reads and hashes the file.
      const first = await store.verify(digest)
      assert.deepEqual(first, { reusedVerification: false })

      // Second verify on the unchanged file reuses the verified stat fingerprint without re-hashing.
      const second = await store.verify(digest)
      assert.deepEqual(second, { reusedVerification: true })

      // Corrupting the file on disk changes its stat fingerprint, forcing re-hash and failing closed.
      await writeFile(filePath, Buffer.from('corrupted-preview-image-bytes'), { mode: 0o600 })
      await expect(store.verify(digest)).rejects.toThrow(BlobCorruptError)

      // Restoring valid bytes and reading re-establishes verification for subsequent verify().
      await writeFile(filePath, bytes, { mode: 0o600 })
      const readBytes = await store.read(digest)
      assert.deepEqual(readBytes, bytes)
      assert.deepEqual(await store.verify(digest), { reusedVerification: true })

      // Unsafe permissions fail even when previously verified.
      await chmod(filePath, 0o644)
      await expect(store.verify(digest)).rejects.toThrow(/unsafe_blob_file/)
      await chmod(filePath, 0o600)

      // Missing file fails with ENOENT even when previously verified.
      await unlink(filePath)
      await expect(store.verify(digest)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
