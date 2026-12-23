import { testId } from '@invimport/contracts/testing'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import {
  type ArchiveDatabase,
  DISABLED,
  DUMP,
  PHOTOS,
  SOURCE_URL,
  STORE_ID,
  archiveDatabase,
  archiveWorld,
  hex,
  writeActivation,
} from '#test/support/archive-world.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { backupArchive } from './archive.service.ts'
import { decodeArchiveManifest } from './archive-model.ts'
import { expectedMigrations } from './compatibility.service.ts'
import type { PgTools } from './pg-tools.ts'

useSystemClock()

describe('archive.service', () => {
  describe('a backup', () => {
    test('holds the dump, every blob and a manifest of both', async (t) => {
      const { tools, config, blobs, asked } = await archiveWorld(t, PHOTOS)
      const { pool, releases } = await archiveDatabase({ blobs })

      const result = await backupArchive(pool, config, tools)

      assert.deepEqual(result, { status: 'archived', blobs: 2, activation: 'disabled' })
      const manifest = decodeArchiveManifest(await readFile(join(config.archive, 'manifest.json')))
      assert.deepInclude(manifest, {
        database_sha256: hex(DUMP),
        store_id: STORE_ID,
        blobs: [...blobs].sort((a, b) => (a.digest < b.digest ? -1 : 1)),
        migrations: await expectedMigrations(),
      })
      for (const bytes of PHOTOS) {
        const copy = await readFile(join(config.archive, 'blobs', hex(bytes)))
        assert.isTrue(copy.equals(bytes))
      }
      assert.deepEqual(asked, [
        ['dump', SOURCE_URL, '00000003-0000001B-1', join(config.archive, 'database.dump')],
      ])
      assert.lengthOf(releases, 1)
    })

    test('locks every table before it reads, and commits only after the dump', async (t) => {
      const { tools, config, blobs } = await archiveWorld(t, PHOTOS)
      const { pool, queries, ran } = await archiveDatabase({ blobs })
      let committed: boolean | undefined
      await backupArchive(pool, config, {
        ...tools,
        dump: async (...given) => {
          committed = ran('COMMIT') >= 0
          await tools.dump(...given)
        },
      })

      assert.strictEqual(
        queries[ran('LOCK TABLE')]!.text,
        'LOCK TABLE public.media_blob,dbos.workflow_status IN SHARE MODE',
      )
      const read = queries.findIndex(({ text }) => text.includes('FROM public.media_blob'))
      assert.isBelow(ran('LOCK TABLE'), read)
      assert.isFalse(committed)
      assert.isAbove(ran('COMMIT'), read)
    })

    test('leaves out a collected blob nothing uses, and fails for one in use', async (t) => {
      const { tools, config, blobs, blobFile, root } = await archiveWorld(t, PHOTOS)
      const [gone, kept] = blobs
      await rm(blobFile(gone!.digest))
      const swept = await archiveDatabase({ blobs })
      const used = await archiveDatabase({ blobs, referenced: [gone!.digest] })

      assert.deepInclude(await backupArchive(swept.pool, config, tools), { blobs: 1 })
      assert.deepEqual(await readdir(join(config.archive, 'blobs')), [kept!.digest])

      const again = { ...config, archive: join(root, 'again') }
      await expect(backupArchive(used.pool, again, tools)).rejects.toThrow('archive_blob_missing')
    })

    test('reads past a full page of collected blobs', async (t) => {
      const { tools, config, blobs } = await archiveWorld(t, PHOTOS)
      const collected = Array.from({ length: 1000 }, (_, index) => ({
        digest: String(index).padStart(64, '0'),
        size: '1',
      }))
      const { pool } = await archiveDatabase({ blobs: [...collected, ...blobs] })

      assert.deepInclude(await backupArchive(pool, config, tools), { blobs: 2 })
    })

    test('does not take a damaged blob for a collected one', async (t) => {
      const { tools, config, blobs, blobFile } = await archiveWorld(t, PHOTOS)
      const path = blobFile(blobs[0]!.digest)
      await rm(path)
      await writeFile(path, 'x'.repeat(Number(blobs[0]!.size)), { mode: 0o600 })
      const { pool, ran } = await archiveDatabase({ blobs })

      await expect(backupArchive(pool, config, tools)).rejects.toThrow()
      assert.strictEqual(ran('COMMIT'), -1)
    })

    test('is refused when what it finds does not add up', async (t) => {
      const { tools, config, blobs, root } = await archiveWorld(t, PHOTOS)
      const wrongSize = blobs.map((blob) => ({ ...blob, size: '3' }))
      let attempt = 0
      for (const [state, change, code] of [
        [{ blobs: wrongSize }, {}, 'archive_blob_size_mismatch'],
        [{ blobs }, { blobRoot: undefined }, 'archive_blob_root_required'],
        [{ relations: [] }, {}, 'database_archive_schema_required'],
        [{ migrations: [] }, {}, 'database_version_quarantined'],
      ] as const) {
        attempt += 1
        const { pool, ran, releases } = await archiveDatabase(state as ArchiveDatabase)
        const archive = join(root, `refused-${attempt}`)

        await expect(backupArchive(pool, { ...config, ...change, archive }, tools)).rejects.toThrow(
          code,
        )
        assert.isAtLeast(ran('ROLLBACK'), 0, code)
        assert.strictEqual(ran('COMMIT'), -1, code)
        assert.lengthOf(releases, 1, code)
        assert.notInclude(await readdir(archive), 'manifest.json', code)
      }
    })

    test('is refused before it writes anything unless its database and gate are right', async (t) => {
      const { tools, config, gate, root } = await archiveWorld(t)
      const { pool } = await archiveDatabase()
      const other = await archiveDatabase({ name: 'intake_other' })
      const elsewhere = { ...config, schedulerDatabaseUrl: `${SOURCE_URL}_2` }

      await expect(backupArchive(pool, elsewhere, tools)).rejects.toThrow(
        'coherent_scheduler_database_required',
      )
      await expect(backupArchive(other.pool, config, tools)).rejects.toThrow(
        'operational_database_mismatch',
      )
      await writeActivation(gate, { ...DISABLED, enabled: true })
      await expect(backupArchive(pool, config, tools)).rejects.toThrow(
        'externally_disabled_apply_required',
      )
      assert.notInclude(await readdir(root), 'archive')
    })

    test('is refused when the gate or the dump changes under it', async (t) => {
      const { tools, config, gate, root } = await archiveWorld(t)
      const { pool, ran } = await archiveDatabase()
      const moved: PgTools = {
        ...tools,
        dump: async (...given) => {
          await tools.dump(...given)
          await writeActivation(gate, { ...DISABLED, epoch: testId('b', 9) })
        },
      }
      await expect(backupArchive(pool, config, moved)).rejects.toThrow(
        'external_activation_changed',
      )
      assert.strictEqual(ran('COMMIT'), -1)

      for (const [mode, bytes] of [
        [0o600, ''],
        [0o644, 'readable by others'],
      ] as const) {
        const shared: PgTools = {
          ...tools,
          dump: (_url, _snapshot, path) => writeFile(path, bytes, { mode }),
        }
        const archive = join(root, `dump-${mode}`)
        await expect(backupArchive(pool, { ...config, archive }, shared)).rejects.toThrow(
          'invalid_database_archive',
        )
      }
    })
  })
})
