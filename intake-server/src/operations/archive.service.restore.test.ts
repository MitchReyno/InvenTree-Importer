import { testId } from '@invimport/contracts/testing'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import {
  DISABLED,
  FRESH_URL,
  PHOTOS,
  STORE_ID,
  archiveDatabase,
  archived,
  hex,
  writeActivation,
} from '#test/support/archive-world.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { restoreArchive } from './archive.service.ts'
import type { PgTools } from './pg-tools.ts'

useSystemClock()

describe('archive.service', () => {
  describe('a restore', () => {
    test('fills an empty database and a new blob store, as another history', async (t) => {
      const { fresh, tools, asked, blobs, empty } = await archived(t)
      const { pool, ran, queries } = await empty()

      const result = await restoreArchive(pool, fresh, tools)

      assert.deepEqual(result, {
        status: 'restored-quarantined',
        blobs: 2,
        activation: 'disabled',
      })
      assert.deepEqual(asked, [['restore', FRESH_URL, join(fresh.archive, 'database.dump')]])
      const store = await BlobStore.initialize(fresh.blobRoot!, STORE_ID)
      for (const { digest } of blobs) {
        assert.strictEqual(hex(await store.read(digest)), digest)
      }
      const history = queries.findIndex(({ text }) => text.includes('history_identity'))
      const owner = queries.findIndex(({ text }) => /credential_owner/i.test(text))
      assert.isAtLeast(ran('BEGIN'), 0)
      assert.isTrue(ran('BEGIN') < history && history < ran('COMMIT'))
      assert.isTrue(ran('BEGIN') < owner && owner < ran('COMMIT'))
    })

    test('restores nothing from an archive that was changed', async (t) => {
      for (const [change, code] of [
        ['database.dump', 'database_archive_corrupt'],
        [join('blobs', hex(PHOTOS[0]!)), 'archive_blob_corrupt'],
      ] as const) {
        const { fresh, tools, asked, empty } = await archived(t)
        const path = join(fresh.archive, change)
        const { length } = await readFile(path)
        await writeFile(path, 'x'.repeat(length))

        await expect(restoreArchive((await empty()).pool, fresh, tools)).rejects.toThrow(code)
        assert.lengthOf(asked, 0)
      }
    })

    test('restores nothing from another build’s archive, or for another gate', async (t) => {
      const { fresh, tools, asked, gate, empty } = await archived(t)
      const { pool } = await empty()
      const path = join(fresh.archive, 'manifest.json')
      const manifest = JSON.parse(await readFile(path, 'utf8'))
      await writeFile(path, JSON.stringify({ ...manifest, migrations: [] }))
      await expect(restoreArchive(pool, fresh, tools)).rejects.toThrow(
        'archive_version_quarantined',
      )

      await writeFile(path, JSON.stringify(manifest))
      await writeActivation(gate, { ...DISABLED, epoch: testId('b', 9) })
      await expect(restoreArchive(pool, fresh, tools)).rejects.toThrow(
        'archive_external_binding_mismatch',
      )
      assert.lengthOf(asked, 0)
    })

    test('goes only to an empty database named for a restore, and a directory it makes', async (t) => {
      const { fresh, tools, asked, config, empty } = await archived(t)
      const used = await empty({ relations: ['public.target'] })
      const live = await archiveDatabase({ relations: [] })
      const { pool } = await empty()

      await expect(restoreArchive(used.pool, fresh, tools)).rejects.toThrow(
        'restore_database_not_empty',
      )
      await expect(restoreArchive(live.pool, config, tools)).rejects.toThrow(
        'fresh_restore_database_required',
      )
      await expect(restoreArchive(pool, { ...fresh, blobRoot: undefined }, tools)).rejects.toThrow(
        'fresh_restore_blob_root_required',
      )
      await expect(
        restoreArchive(pool, { ...fresh, blobRoot: config.blobRoot }, tools),
      ).rejects.toMatchObject({ code: 'EEXIST' })
      assert.lengthOf(asked, 0)
    })

    test('stops before the blobs when the dump was not of this archive', async (t) => {
      const { fresh, tools, empty, root } = await archived(t)
      let attempt = 0
      for (const change of [{ store: testId('b', 8) }, { migrations: [] }]) {
        attempt += 1
        const { pool, ran } = await empty(change)
        const blobRoot = join(root, `restored-${attempt}`)

        await expect(restoreArchive(pool, { ...fresh, blobRoot }, tools)).rejects.toThrow(
          'restore_identity_mismatch',
        )
        assert.strictEqual(ran('BEGIN'), -1)
        assert.deepEqual(await readdir(blobRoot), [])
      }
    })

    test('rolls back when its history cannot be renewed, and reports a changed gate', async (t) => {
      const { fresh, tools, empty, gate, root } = await archived(t)
      const broken = await empty({ refuses: 'history_identity' })
      await expect(restoreArchive(broken.pool, fresh, tools)).rejects.toThrow(
        'refused: history_identity',
      )
      assert.isAtLeast(broken.ran('ROLLBACK'), 0)
      assert.strictEqual(broken.ran('COMMIT'), -1)
      assert.lengthOf(broken.releases, 1)

      const { pool } = await empty()
      const moved: PgTools = {
        ...tools,
        restore: () => writeActivation(gate, { ...DISABLED, epoch: testId('b', 9) }),
      }
      const again = { ...fresh, blobRoot: join(root, 'again') }
      await expect(restoreArchive(pool, again, moved)).rejects.toThrow(
        'external_activation_changed',
      )
    })
  })
})
