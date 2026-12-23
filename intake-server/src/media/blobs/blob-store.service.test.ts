import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, describe, test } from 'vitest'
import {
  mkdtemp,
  mkdir,
  chmod,
  readFile,
  writeFile,
  symlink,
  rm,
  realpath,
  utimes,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { BlobStore, MAX_BLOB_BYTES } from './blob-store.service.ts'

useSystemClock()

describe('blob-store.service', async () => {
  // This records the transaction-lock request only; PostgreSQL exclusion has a separate PG test.
  const locks: string[] = []
  const { pool } = fakePool([
    {
      match: 'pg_advisory_xact_lock',
      reply: ([key]) => {
        locks.push(key as string)
        return []
      },
    },
  ])
  const client = await pool.connect()

  async function fixture(work: (root: string, store: BlobStore) => Promise<void>) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-media-file-')))
    try {
      const store = await BlobStore.initialize(root, randomUUID())
      await work(root, store)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  test('literal bytes are private, hash checked and deduplicated without rewriting', async () => {
    await fixture(async (root, store) => {
      const bytes = Buffer.from('abc')
      const first = await store.publish(client, bytes)
      assert.deepEqual(first, {
        digest: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
        size: '3',
      })
      assert.deepEqual(await store.read(first.digest), bytes)
      const second = await store.publish(client, bytes)
      assert.deepEqual(second, first)
      assert.strictEqual(locks.at(-1), locks.at(-2))
      const path = join(root, 'objects', 'ba', first.digest)
      await writeFile(path, 'abd')
      await expect(store.read(first.digest)).rejects.toThrow(/blob_corrupt/)
      await expect(store.publish(client, bytes)).rejects.toThrow(/blob_corrupt/)
      assert.strictEqual((await readFile(path)).toString(), 'abd')
    })
  })

  test('traversal, symlinks, public directories and byte bombs fail closed', async () => {
    await fixture(async (root, store) => {
      await expect(store.read('../escape')).rejects.toThrow(/invalid_blob_digest/)
      await expect(store.publish(client, Buffer.alloc(0))).rejects.toThrow(/upload_byte_limit/)
      await expect(store.publish(client, Buffer.alloc(MAX_BLOB_BYTES + 1))).rejects.toThrow(
        /upload_byte_limit/,
      )
      const directory = join(root, 'objects', 'ab')
      await mkdir(directory, { mode: 0o700 })
      await symlink(join(root, 'outside'), join(directory, 'ab'.repeat(32)))
      await expect(store.read('ab'.repeat(32))).rejects.toThrow()
      await chmod(directory, 0o755)
      await expect(store.read('ab'.repeat(32))).rejects.toThrow(/unsafe_blob_directory/)
    })
  })

  test('explicit collection retains references and refuses recent cutoff', async () => {
    await fixture(async (_root, store) => {
      const blob = await store.publish(client, Buffer.from('retained'))
      await expect(
        store.collect(client, blob.digest, new Date(), async () => false),
      ).rejects.toThrow(/unsafe_gc_age/)
      assert.strictEqual(
        await store.collect(
          client,
          blob.digest,
          new Date(Date.now() - 172800000),
          async () => true,
        ),
        false,
      )
      assert.strictEqual((await store.read(blob.digest)).toString(), 'retained')
    })
  })

  test('an old blob nothing references is collected, and a young one is kept', async () => {
    await fixture(async (root, store) => {
      const blob = await store.publish(client, Buffer.from('released'))
      const path = join(root, 'objects', blob.digest.slice(0, 2), blob.digest)
      const cutoff = new Date(Date.now() - 172800000)
      const collect = () => store.collect(client, blob.digest, cutoff, async () => false)

      assert.isFalse(await collect())
      assert.isTrue(await store.has(blob.digest))
      await utimes(path, new Date(0), new Date(0))
      assert.isTrue(await collect())
      assert.isFalse(await store.has(blob.digest))
      // Nothing is left to collect a second time.
      assert.isFalse(await collect())
    })
  })

  test('private root binds one durable database identity and refuses foreign or unmarked data', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-media-binding-')))
    const first = randomUUID()
    try {
      await BlobStore.initialize(root, first)
      await BlobStore.initialize(root, first)
      await expect(BlobStore.initialize(root, randomUUID())).rejects.toThrow(/identity_mismatch/)
      const marker = join(root, '.media-store.json')
      assert.strictEqual(
        await readFile(marker, 'utf8'),
        JSON.stringify({ version: 'media-store/1', store_id: first }) + '\n',
      )
      await chmod(marker, 0o644)
      await expect(BlobStore.initialize(root, first)).rejects.toThrow(/unsafe_media_store_marker/)
      await chmod(marker, 0o600)
      await rm(marker)
      await expect(BlobStore.initialize(root, first)).rejects.toThrow(
        /unbound_nonempty_media_store/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  // TODO(#1207): under heavy load the placement guard sometimes reports a write here.
  test('competing foreign bindings cannot both own the same previously empty root', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-media-bind-race-')))
    try {
      const results = await Promise.allSettled([
        BlobStore.initialize(root, randomUUID()),
        BlobStore.initialize(root, randomUUID()),
      ])
      assert.strictEqual(results.filter((result) => result.status === 'fulfilled').length, 1)
      assert.strictEqual(results.filter((result) => result.status === 'rejected').length, 1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
