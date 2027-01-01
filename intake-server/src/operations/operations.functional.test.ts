import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { manualFixture } from '#test/support/manual.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { ownedPgTools } from '#test/support/pg-tools.ts'
import { mediaService } from '#/media/media.service.ts'
import { PART_ATTACHMENT_PNG } from '#test/support/part-attachment.ts'
import { backupArchive, restoreArchive } from '#/operations/archive.service.ts'
import { MAX_ARCHIVE_BLOBS } from '#/operations/archive-model.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { PACKAGED_DATABASE } from '#/operations/config.ts'
import { compatibleSchema } from '#/operations/compatibility.service.ts'
import { requireDisabledGate } from '#/operations/quiescence.ts'
import { registerReadiness } from '#/operations/readiness.ts'
import { createServer } from '#/api/server.ts'
import { readHistoryId } from '#/operations/history-identity.service.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { migrate } from '#/operations/migrate.service.ts'
import type { PgTools } from '#/operations/pg-tools.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { database } from '#/db/database.ts'

useSystemClock()

const UNFINISHED_SIGN_IN = `INSERT INTO access_login
  VALUES (sha256('state'), sha256('browser'), repeat('n',43), repeat('v',43),
    'http://127.0.0.1:4310', '/', now(), now() + interval '10 minutes')`

/** How many sessions and unfinished sign-ins a database holds. */
async function signIns(pool: Pool) {
  const { rows } = await pool.query<{ sessions: number; logins: number }>(
    `SELECT (SELECT count(*)::int FROM access_session) AS sessions,
      (SELECT count(*)::int FROM access_login) AS logins`,
  )
  return [rows[0].sessions, rows[0].logins]
}

describe('operations', () => {
  async function disabled(root: string) {
    const path = join(root, 'activation.json')
    const activation = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...activation, enabled: false }), { mode: 0o600 })
  }

  test(
    'actual PostgreSQL dump/restore retains exact original blobs and identity while remaining externally disabled',
    { timeout: 30000 },
    async () => {
      const fixture = await manualFixture({ media: true })
      const restored = await isolatedDatabase({ migrate: false, restore: true })
      const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-archive-')))
      try {
        const capture = await fixture.seedCapture()
        const repository = mediaService(fixture.api.pool, fixture.config, fixture.store!)
        const media = await repository.snapshot(capture.batch.id)
        await repository.upload(
          capture.batch.id,
          randomUUID(),
          media.revision,
          'Retained original',
          PART_ATTACHMENT_PNG,
        )
        await disabled(fixture.gateRoot)
        const config = {
          databaseUrl: fixture.db.url,
          schedulerDatabaseUrl: fixture.scheduler.url,
          gateRoot: fixture.gateRoot,
          blobRoot: join(fixture.root, 'blobs'),
          archive: join(root, 'archive'),
        }
        // A signed-in owner and an unfinished sign-in, neither of which an archive may hold.
        const { actorId, targetId, targetContextId } = fixture.config
        await fixture.db.pool.query(
          `INSERT INTO operator_identity
             VALUES ($1,$2,'https://inventree.example/o','bench-intake','7',$3,$4,now())`,
          [randomUUID(), actorId, targetId, targetContextId],
        )
        await fixture.db.pool.query(
          `INSERT INTO access_session SELECT sha256('session'), id, substr(sha256('key'),1,16),
             sha256('tokens'), now(), NULL, now(), now() FROM operator_identity`,
        )
        await fixture.db.pool.query(UNFINISHED_SIGN_IN)
        assert.strictEqual((await backupArchive(fixture.db.pool, config, ownedPgTools)).blobs, 1)
        const manifest = JSON.parse(await readFile(join(config.archive, 'manifest.json'), 'utf8'))
        assert.strictEqual(manifest.credentials, 'excluded')
        assert.deepEqual((await readdir(config.archive)).sort(), [
          'blobs',
          'database.dump',
          'manifest.json',
        ])
        const result = await restoreArchive(
          restored.pool,
          {
            ...config,
            databaseUrl: restored.url,
            schedulerDatabaseUrl: restored.url,
            blobRoot: join(root, 'restored-blobs'),
          },
          {
            ...ownedPgTools,
            restore: async (url, source) => {
              await ownedPgTools.restore(url, source)
              assert.deepEqual(await signIns(restored.pool), [0, 0])
              // As an archive made by another tool could hold.
              await restored.pool.query(UNFINISHED_SIGN_IN)
            },
          },
        )
        assert.strictEqual(result.status, 'restored-quarantined')
        assert.deepEqual(await signIns(fixture.db.pool), [1, 1])
        assert.deepEqual(await signIns(restored.pool), [0, 0])
        assert.strictEqual((await requireDisabledGate(fixture.gateRoot)).activation.enabled, false)
        assert.strictEqual(await compatibleSchema(restored.pool), true)
        const store = await BlobStore.initialize(join(root, 'restored-blobs'), manifest.store_id)
        assert.ok(
          (await store.read(createHash('sha256').update(PART_ATTACHMENT_PNG).digest('hex'))).equals(
            PART_ATTACHMENT_PNG,
          ),
        )
        assert.strictEqual(
          (await restored.pool.query('SELECT count(*) FROM media_version')).rows[0].count,
          '1',
        )
        // The restored database is another history, so open tabs can't carry state across it.
        const original = await readHistoryId(fixture.db.pool)
        const rotated = await restored.pool.query<{ id: string }>('SELECT id FROM history_identity')
        assert.strictEqual(rotated.rows.length, 1)
        assert.notStrictEqual(rotated.rows[0].id, original)
        // And another credential owner, so it never deletes the source's versions in a shared VM.
        const owner = 'SELECT owner_id FROM agent_credential_owner'
        const restoredOwner = await restored.pool.query<{ owner_id: string }>(owner)
        const sourceOwner = await fixture.db.pool.query<{ owner_id: string }>(owner)
        assert.strictEqual(restoredOwner.rows.length, 1)
        assert.notStrictEqual(restoredOwner.rows[0].owner_id, sourceOwner.rows[0].owner_id)
        // A restricted web role on the restored database reads the rotated identity and boots cleanly.
        const webRole = `intake_${randomUUID().replaceAll('-', '')}`
        const webPassword = randomUUID()
        await restored.pool.query(
          `CREATE ROLE ${webRole} LOGIN PASSWORD '${webPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 6`,
        )
        await grantFoundation(restored.pool, webRole)
        const webUrl = new URL(restored.url)
        webUrl.username = webRole
        webUrl.password = webPassword
        const webDb = database(webUrl.toString())
        let restoredApp: ReturnType<typeof createServer> | undefined
        try {
          const webHistory = await readHistoryId(webDb.pool)
          assert.strictEqual(webHistory, rotated.rows[0].id)
          for (const statement of [
            'UPDATE history_identity SET id=gen_random_uuid()',
            'DELETE FROM history_identity',
            'INSERT INTO history_identity(singleton,id) VALUES (false,gen_random_uuid())',
          ]) {
            await expect(webDb.pool.query(statement), statement).rejects.toMatchObject({
              code: '42501',
            })
          }
          restoredApp = createServer(fixture.config, { mediaEnabled: false, historyId: webHistory })
          registerReadiness(restoredApp, webDb.pool, fixture.config, false, 'synthetic-session/1')
          const host = new URL(fixture.config.origin).host
          const bootResponse = await restoredApp.inject({
            method: 'GET',
            url: '/api/v1/bootstrap',
            headers: { host },
          })
          assert.strictEqual(bootResponse.statusCode, 200, bootResponse.body)
          assert.strictEqual(bootResponse.headers['x-intake-history'], webHistory)
          assert.strictEqual(bootResponse.json().history_id, webHistory)
          const readyResponse = await restoredApp.inject({
            method: 'GET',
            url: '/api/v1/readiness',
            headers: { host },
          })
          assert.strictEqual(readyResponse.statusCode, 200, readyResponse.body)
          assert.strictEqual(readyResponse.headers['x-intake-history'], webHistory)
        } finally {
          await restoredApp?.close()
          await webDb.close()
          await restored.pool.query(`DROP OWNED BY ${webRole}; DROP ROLE ${webRole}`)
        }
        await expect(
          restoreArchive(
            restored.pool,
            {
              ...config,
              databaseUrl: restored.url,
              schedulerDatabaseUrl: restored.url,
              blobRoot: join(root, 'another-root'),
            },
            ownedPgTools,
          ),
        ).rejects.toThrow(/restore_database_not_empty/)
        await expect(backupArchive(fixture.db.pool, config, ownedPgTools)).rejects.toThrow(/EEXIST/)
      } finally {
        await restored.dispose()
        await fixture.dispose()
      }
    },
  )

  /** In-process `PgTools` stand-in for archive tests that don't exercise real pg_dump/pg_restore. */
  function fakePgTools(onRestore?: (url: string, source: string) => Promise<void>): PgTools {
    return {
      dump: async (_url, _snapshot, destination) => {
        await writeFile(destination, 'fake-pg-dump\n', { mode: 0o600 })
      },
      restore: async (url, source) => {
        if (!onRestore) {
          throw new Error('unexpected_fake_restore')
        }
        await onRestore(url, source)
      },
    }
  }

  test(
    'archive refuses active gates, split scheduler history and corrupt bytes without activating or overwriting',
    { timeout: 30000 },
    async () => {
      const fixture = await manualFixture()
      const restored = await isolatedDatabase({ migrate: false, restore: true })
      const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-archive-refusal-')))
      const tools = fakePgTools()
      try {
        const config = {
          databaseUrl: fixture.db.url,
          schedulerDatabaseUrl: fixture.scheduler.url,
          gateRoot: fixture.gateRoot,
          archive: join(root, 'archive'),
        }
        await expect(backupArchive(fixture.db.pool, config, tools)).rejects.toThrow(
          /externally_disabled_apply_required/,
        )
        await disabled(fixture.gateRoot)
        await expect(
          backupArchive(fixture.db.pool, { ...config, schedulerDatabaseUrl: restored.url }, tools),
        ).rejects.toThrow(/coherent_scheduler_database_required/)
        await expect(
          backupArchive(
            fixture.db.pool,
            { ...config, databaseUrl: restored.url, schedulerDatabaseUrl: restored.url },
            tools,
          ),
        ).rejects.toThrow(/operational_database_mismatch/)
        await backupArchive(fixture.db.pool, config, tools)
        // The packaged database may be backed up, never restored over.
        const packagedUrl = `postgresql://admin:p@127.0.0.1/${PACKAGED_DATABASE}`
        const packaged = fakePool([
          { match: 'current_database()', reply: () => [{ name: PACKAGED_DATABASE }] },
        ])
        await expect(
          restoreArchive(
            packaged.pool,
            {
              ...config,
              databaseUrl: packagedUrl,
              schedulerDatabaseUrl: packagedUrl,
              blobRoot: join(root, 'packaged-root'),
            },
            tools,
          ),
        ).rejects.toThrow(/fresh_restore_database_required/)
        const activationPath = join(fixture.gateRoot, 'activation.json')
        const activation = await readFile(activationPath, 'utf8')
        await writeFile(
          activationPath,
          JSON.stringify({ ...JSON.parse(activation), epoch: randomUUID() }),
          { mode: 0o600 },
        )
        await expect(
          restoreArchive(
            restored.pool,
            {
              ...config,
              databaseUrl: restored.url,
              schedulerDatabaseUrl: restored.url,
              blobRoot: join(root, 'wrong-identity-root'),
            },
            tools,
          ),
        ).rejects.toThrow(/archive_external_binding_mismatch/)
        await writeFile(activationPath, activation, { mode: 0o600 })
        await writeFile(join(config.archive, 'database.dump'), 'Corrupt archive', { mode: 0o600 })
        await expect(
          restoreArchive(
            restored.pool,
            {
              ...config,
              databaseUrl: restored.url,
              schedulerDatabaseUrl: restored.url,
              blobRoot: join(root, 'restore-root'),
            },
            tools,
          ),
        ).rejects.toThrow(/database_archive_corrupt/)
        assert.strictEqual(
          (await restored.pool.query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"))
            .rows[0].count,
          '0',
        )
        assert.strictEqual((await requireDisabledGate(fixture.gateRoot)).activation.enabled, false)
      } finally {
        await restored.dispose()
        await fixture.dispose()
      }
    },
  )

  test(
    'the archive skips collected blobs nothing references and fails on a referenced one with no file',
    { timeout: 60000 },
    async () => {
      const fixture = await manualFixture({ media: true })
      const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-archive-')))
      try {
        const capture = await fixture.seedCapture()
        const repository = mediaService(fixture.api.pool, fixture.config, fixture.store!)
        const media = await repository.snapshot(capture.batch.id)
        await repository.upload(
          capture.batch.id,
          randomUUID(),
          media.revision,
          'Retained original',
          PART_ATTACHMENT_PNG,
        )
        // Swept figure renders: their immutable rows stay after the sweep collected their files.
        // More of them than a page of rows, and than the archive's blob limit.
        await fixture.db.pool.query(
          `INSERT INTO media_blob(digest,byte_size)
         SELECT sha256(('collected render ' || n)::bytea), 16 FROM generate_series(1, $1::int) n`,
          [MAX_ARCHIVE_BLOBS + 1],
        )
        await disabled(fixture.gateRoot)
        const config = {
          databaseUrl: fixture.db.url,
          schedulerDatabaseUrl: fixture.scheduler.url,
          gateRoot: fixture.gateRoot,
          blobRoot: join(fixture.root, 'blobs'),
          archive: join(root, 'archive'),
        }
        const sourceStoreId = await readMediaStoreIdentity(fixture.db.pool)
        const tools = fakePgTools(async (url) => {
          const target = database(url)
          try {
            await migrate(target.pool)
            await target.pool.query('ALTER TABLE media_store_identity DISABLE TRIGGER USER')
            await target.pool.query('UPDATE media_store_identity SET store_id=$1', [sourceStoreId])
            await target.pool.query('ALTER TABLE media_store_identity ENABLE TRIGGER USER')
          } finally {
            await target.close()
          }
        })
        assert.strictEqual((await backupArchive(fixture.db.pool, config, tools)).blobs, 1)
        const manifest = JSON.parse(await readFile(join(config.archive, 'manifest.json'), 'utf8'))
        const original = createHash('sha256').update(PART_ATTACHMENT_PNG).digest('hex')
        assert.deepEqual(
          manifest.blobs.map((blob: { digest: string }) => blob.digest),
          [original],
        )

        // The archive restores, with the original's bytes and activation still disabled.
        const restored = await isolatedDatabase({ migrate: false, restore: true })
        try {
          const result = await restoreArchive(
            restored.pool,
            {
              ...config,
              databaseUrl: restored.url,
              schedulerDatabaseUrl: restored.url,
              blobRoot: join(root, 'restored-blobs'),
            },
            tools,
          )
          assert.strictEqual(result.status, 'restored-quarantined')
          assert.strictEqual(
            (await requireDisabledGate(fixture.gateRoot)).activation.enabled,
            false,
          )
          const restoredStore = await BlobStore.initialize(
            join(root, 'restored-blobs'),
            manifest.store_id,
          )
          assert.ok((await restoredStore.read(original)).equals(PART_ATTACHMENT_PNG))
        } finally {
          await restored.dispose()
        }

        // The original's file going missing is never skipped: a version references it.
        await rm(join(config.blobRoot, 'objects', original.slice(0, 2), original))
        await expect(
          backupArchive(fixture.db.pool, { ...config, archive: join(root, 'second') }, tools),
        ).rejects.toThrow(/archive_blob_missing/)
      } finally {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      }
    },
  )
})
