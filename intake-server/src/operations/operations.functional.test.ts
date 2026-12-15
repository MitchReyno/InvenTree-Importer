import { useSystemClock } from '#test/support/clocks.ts'
import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { manualFixture } from '#test/support/manual.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { ownedPgTools } from '#test/support/pg-tools.ts'
import { mediaService } from '#/media/media.service.ts'
import { PART_ATTACHMENT_PNG } from '#test/support/part-attachment.ts'
import { backupArchive, restoreArchive } from '#/operations/archive.service.ts'
import { MAX_ARCHIVE_BLOBS } from '#/operations/archive-model.ts'
import { BlobStore } from '#/media/blob-store.service.ts'
import { compatibleSchema } from '#/operations/compatibility.service.ts'
import { requireDisabledGate } from '#/operations/quiescence.ts'
import { registerReadiness } from '#/operations/readiness.ts'
import { createServer } from '#/api/server.ts'
import { readHistoryId } from '#/operations/history-identity.service.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { database } from '#/db/database.ts'
import { describe } from 'node:test'

useSystemClock()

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
        assert.equal((await backupArchive(fixture.db.pool, config, ownedPgTools)).blobs, 1)
        const manifest = JSON.parse(await readFile(join(config.archive, 'manifest.json'), 'utf8'))
        assert.equal(manifest.credentials, 'excluded')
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
          ownedPgTools,
        )
        assert.equal(result.status, 'restored-quarantined')
        assert.equal((await requireDisabledGate(fixture.gateRoot)).activation.enabled, false)
        assert.equal(await compatibleSchema(restored.pool), true)
        const store = await BlobStore.initialize(join(root, 'restored-blobs'), manifest.store_id)
        assert.ok(
          (await store.read(createHash('sha256').update(PART_ATTACHMENT_PNG).digest('hex'))).equals(
            PART_ATTACHMENT_PNG,
          ),
        )
        assert.equal(
          (await restored.pool.query('SELECT count(*) FROM media_version')).rows[0].count,
          '1',
        )
        // The restored database is another history, so open tabs can't carry state across it.
        const original = await readHistoryId(fixture.db.pool)
        const rotated = await restored.pool.query<{ id: string }>('SELECT id FROM history_identity')
        assert.equal(rotated.rows.length, 1)
        assert.notEqual(rotated.rows[0].id, original)
        // And another credential owner, so it never deletes the source's versions in a shared VM.
        const owner = 'SELECT owner_id FROM agent_credential_owner'
        const restoredOwner = await restored.pool.query<{ owner_id: string }>(owner)
        const sourceOwner = await fixture.db.pool.query<{ owner_id: string }>(owner)
        assert.equal(restoredOwner.rows.length, 1)
        assert.notEqual(restoredOwner.rows[0].owner_id, sourceOwner.rows[0].owner_id)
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
          assert.equal(webHistory, rotated.rows[0].id)
          for (const statement of [
            'UPDATE history_identity SET id=gen_random_uuid()',
            'DELETE FROM history_identity',
            'INSERT INTO history_identity(singleton,id) VALUES (false,gen_random_uuid())',
          ]) {
            await assert.rejects(webDb.pool.query(statement), { code: '42501' }, statement)
          }
          restoredApp = createServer(
            fixture.config,
            { mediaEnabled: false, historyId: webHistory },
            discardLog(systemClock),
            systemClock,
          )
          registerReadiness(restoredApp, webDb.pool, fixture.config, false, 'synthetic-session/1')
          const host = new URL(fixture.config.origin).host
          const bootResponse = await restoredApp.inject({
            method: 'GET',
            url: '/api/v1/bootstrap',
            headers: { host },
          })
          assert.equal(bootResponse.statusCode, 200, bootResponse.body)
          assert.equal(bootResponse.headers['x-intake-history'], webHistory)
          assert.equal(bootResponse.json().history_id, webHistory)
          const readyResponse = await restoredApp.inject({
            method: 'GET',
            url: '/api/v1/readiness',
            headers: { host },
          })
          assert.equal(readyResponse.statusCode, 200, readyResponse.body)
          assert.equal(readyResponse.headers['x-intake-history'], webHistory)
        } finally {
          await restoredApp?.close()
          await webDb.close()
          await restored.pool.query(`DROP OWNED BY ${webRole}; DROP ROLE ${webRole}`)
        }
        await assert.rejects(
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
          /restore_database_not_empty/,
        )
        await assert.rejects(backupArchive(fixture.db.pool, config, ownedPgTools), /EEXIST/)
      } finally {
        await restored.dispose()
        await fixture.dispose()
      }
    },
  )

  test(
    'archive refuses active gates, split scheduler history and corrupt bytes without activating or overwriting',
    { timeout: 30000 },
    async () => {
      const fixture = await manualFixture()
      const restored = await isolatedDatabase({ migrate: false, restore: true })
      const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-archive-refusal-')))
      try {
        const config = {
          databaseUrl: fixture.db.url,
          schedulerDatabaseUrl: fixture.scheduler.url,
          gateRoot: fixture.gateRoot,
          archive: join(root, 'archive'),
        }
        await assert.rejects(
          backupArchive(fixture.db.pool, config, ownedPgTools),
          /externally_disabled_apply_required/,
        )
        await disabled(fixture.gateRoot)
        await assert.rejects(
          backupArchive(
            fixture.db.pool,
            { ...config, schedulerDatabaseUrl: restored.url },
            ownedPgTools,
          ),
          /coherent_scheduler_database_required/,
        )
        await assert.rejects(
          backupArchive(
            fixture.db.pool,
            { ...config, databaseUrl: restored.url, schedulerDatabaseUrl: restored.url },
            ownedPgTools,
          ),
          /operational_database_mismatch/,
        )
        await backupArchive(fixture.db.pool, config, ownedPgTools)
        const activationPath = join(fixture.gateRoot, 'activation.json')
        const activation = await readFile(activationPath, 'utf8')
        await writeFile(
          activationPath,
          JSON.stringify({ ...JSON.parse(activation), epoch: randomUUID() }),
          { mode: 0o600 },
        )
        await assert.rejects(
          restoreArchive(
            restored.pool,
            {
              ...config,
              databaseUrl: restored.url,
              schedulerDatabaseUrl: restored.url,
              blobRoot: join(root, 'wrong-identity-root'),
            },
            ownedPgTools,
          ),
          /archive_external_binding_mismatch/,
        )
        await writeFile(activationPath, activation, { mode: 0o600 })
        await writeFile(join(config.archive, 'database.dump'), 'Corrupt archive', { mode: 0o600 })
        await assert.rejects(
          restoreArchive(
            restored.pool,
            {
              ...config,
              databaseUrl: restored.url,
              schedulerDatabaseUrl: restored.url,
              blobRoot: join(root, 'restore-root'),
            },
            ownedPgTools,
          ),
          /database_archive_corrupt/,
        )
        assert.equal(
          (await restored.pool.query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"))
            .rows[0].count,
          '0',
        )
        assert.equal((await requireDisabledGate(fixture.gateRoot)).activation.enabled, false)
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
        assert.equal((await backupArchive(fixture.db.pool, config, ownedPgTools)).blobs, 1)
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
            ownedPgTools,
          )
          assert.equal(result.status, 'restored-quarantined')
          assert.equal((await requireDisabledGate(fixture.gateRoot)).activation.enabled, false)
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
        await assert.rejects(
          backupArchive(
            fixture.db.pool,
            { ...config, archive: join(root, 'second') },
            ownedPgTools,
          ),
          /archive_blob_missing/,
        )
      } finally {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      }
    },
  )

  test('readiness is read-only, redacted and refuses incompatible schema or context', async () => {
    const fixture = await manualFixture()
    const app = createServer(fixture.config, undefined, discardLog(systemClock), systemClock)
    registerReadiness(app, fixture.api.pool, fixture.config, false, 'synthetic-session/1')
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/readiness',
        headers: { host: new URL(fixture.config.origin).host },
      })
      assert.equal(response.statusCode, 200, response.body)
      assert.equal(response.json().web, 'unavailable')
      // Started without a deployment, as a read-only target is, approvals write nowhere.
      assert.equal(response.json().apply, 'separately-supervised')
      assert.equal(response.json().apply_target, 'none')
      const ownedApp = createServer(fixture.config, undefined, discardLog(systemClock), systemClock)
      registerReadiness(
        ownedApp,
        fixture.api.pool,
        fixture.config,
        false,
        'synthetic-session/1',
        fixture.config.deploymentId,
      )
      try {
        const owned = await ownedApp.inject({
          method: 'GET',
          url: '/api/v1/readiness',
          headers: { host: new URL(fixture.config.origin).host },
        })
        assert.equal(owned.json().apply_target, 'owned_test')
        assert.equal(owned.body.includes(fixture.fake.origin), false)
      } finally {
        await ownedApp.close()
      }
      // The VM tool profiles, `/3` and the stage profile `/4`, give sessions web access, so
      // Settings › Agents enables the Web research switches.
      for (const profile of ['shared-vm-agent/3', 'shared-vm-agent/4']) {
        const vmApp = createServer(fixture.config, undefined, discardLog(systemClock), systemClock)
        registerReadiness(vmApp, fixture.api.pool, fixture.config, false, profile)
        try {
          const vm = await vmApp.inject({
            method: 'GET',
            url: '/api/v1/readiness',
            headers: { host: new URL(fixture.config.origin).host },
          })
          assert.equal(vm.json().web, 'available', profile)
        } finally {
          await vmApp.close()
        }
      }
      assert.equal(response.body.includes(fixture.config.apiKey), false)
      assert.equal(response.body.includes(fixture.db.url), false)
      const shadow = await fixture.db.pool.connect()
      try {
        await shadow.query(
          'CREATE TEMP TABLE schema_migration AS SELECT * FROM public.schema_migration',
        )
        await fixture.db.pool.query(
          'UPDATE public.schema_migration SET sha256=$1 WHERE name=(SELECT min(name) FROM public.schema_migration)',
          ['0'.repeat(64)],
        )
        assert.equal(
          await compatibleSchema(shadow),
          false,
          'temporary valid hashes cannot hide public migration drift',
        )
      } finally {
        shadow.release(true)
      }
      assert.equal(await compatibleSchema(fixture.api.pool), false)
      const stale = await app.inject({
        method: 'GET',
        url: '/api/v1/readiness',
        headers: { host: new URL(fixture.config.origin).host },
      })
      assert.equal(stale.statusCode, 503)
      assert.equal((await fixture.fake.records()).filter((row) => row.method === 'POST').length, 0)
    } finally {
      await app.close()
      await fixture.dispose()
    }
  })
})
