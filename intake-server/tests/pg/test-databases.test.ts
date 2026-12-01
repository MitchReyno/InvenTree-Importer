import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import type { Pool } from 'pg'
import { migrate } from '#/operations/migrate.ts'
import {
  adminPool,
  isolatedDatabase,
  migratedTemplateName,
  testAdminUrl,
} from '../support/database.ts'
import { STALE_ALLOCATION_POLICY, sweepStaleAllocations } from '../support/stale-allocations.ts'

async function migrationFiles() {
  const names = await readdir(new URL('../../migrations/', import.meta.url))
  return names.filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name)).sort()
}

async function ownedDatabase(t: TestContext, options: { migrate?: boolean } = {}) {
  const db = await isolatedDatabase(options)
  t.after(() => db.dispose())
  return db
}

async function tableOid(pool: Pool, table: string) {
  const result = await pool.query<{ oid: number }>('SELECT $1::regclass::oid AS oid', [table])
  return result.rows[0].oid
}

async function storeId(pool: Pool) {
  const result = await pool.query<{ store_id: string }>('SELECT store_id FROM media_store_identity')
  return result.rows.map((row) => row.store_id)
}

test('migrated test databases are clones of one connection-refusing template', async (t) => {
  const first = await ownedDatabase(t)
  const second = await ownedDatabase(t)
  const admin = adminPool(testAdminUrl())
  t.after(() => admin.end())

  const applied = await first.pool.query<{ name: string }>(
    'SELECT name FROM schema_migration ORDER BY name',
  )
  assert.deepEqual(
    applied.rows.map((row) => row.name),
    await migrationFiles(),
  )
  // Separately migrated databases get new table OIDs; clones copy the template's.
  assert.equal(
    await tableOid(first.pool, 'capture_batch'),
    await tableOid(second.pool, 'capture_batch'),
  )
  await migrate(first.pool)

  const template = await admin.query<{ datistemplate: boolean; datallowconn: boolean }>(
    'SELECT datistemplate, datallowconn FROM pg_database WHERE datname=$1',
    [await migratedTemplateName()],
  )
  assert.deepEqual(template.rows, [{ datistemplate: true, datallowconn: false }])
})

test('each clone has its own immutable media store identity', async (t) => {
  const first = await ownedDatabase(t)
  const second = await ownedDatabase(t)

  const firstIds = await storeId(first.pool)
  const secondIds = await storeId(second.pool)
  assert.equal(firstIds.length, 1)
  assert.equal(secondIds.length, 1)
  assert.notEqual(firstIds[0], secondIds[0])
  await assert.rejects(
    first.pool.query('UPDATE media_store_identity SET store_id = gen_random_uuid()'),
  )
})

test('an unmigrated test database stays empty for historical-upgrade fixtures', async (t) => {
  const db = await ownedDatabase(t, { migrate: false })
  const table = await db.pool.query("SELECT to_regclass('public.schema_migration') AS name")
  assert.deepEqual(table.rows, [{ name: null }])
})

test('the production sweep only matches disposable test databases and other templates', () => {
  const testDatabase = new RegExp(STALE_ALLOCATION_POLICY.testDatabasePattern)
  const template = new RegExp(STALE_ALLOCATION_POLICY.templatePattern)
  const hex = '0123456789abcdef0123456789abcdef'

  assert.equal(testDatabase.test(`intake_test_${hex}`), true)
  assert.equal(template.test(`intake_template_${hex}`), true)
  for (const kept of [
    `intake_restore_${hex}`,
    `intake_dev_${hex}`,
    'intake_dev',
    'inventree',
    `intake_template_${hex}_building`,
  ]) {
    assert.equal(testDatabase.test(kept) || template.test(kept), false, kept)
  }
  assert.ok(STALE_ALLOCATION_POLICY.testDatabaseHours >= 72)
})

test('a socket or endpoint-overriding admin URL is refused before any connection', (t) => {
  const original = process.env.INTAKE_TEST_ADMIN_URL
  t.after(() => {
    process.env.INTAKE_TEST_ADMIN_URL = original
  })
  for (const url of [
    'socket://postgres@localhost/postgres',
    'postgres://postgres@127.0.0.1:55433/postgres?host=db.example',
  ]) {
    process.env.INTAKE_TEST_ADMIN_URL = url
    assert.throws(() => testAdminUrl(), /test_database_must_be_local_admin/, url)
  }
})

test('the stale sweep drops old unconnected databases and keeps connected ones', async () => {
  const admin = adminPool(testAdminUrl())
  // Pools connect lazily, so `abandoned` has no connection unless it is queried.
  const abandoned = await isolatedDatabase({ migrate: false })
  const running = await isolatedDatabase({ migrate: false })
  const held = await running.pool.connect()
  try {
    // Scoped to this test's databases at zero age, so no other allocation is ever a candidate.
    const sweep = await sweepStaleAllocations(admin, await migratedTemplateName(), {
      testDatabasePattern: `^(${abandoned.name}|${running.name})$`,
      testDatabaseHours: 0,
      templatePattern: '^$',
      templateDays: 0,
    })

    assert.deepEqual(sweep, { dropped: [abandoned.name], failures: [] })
    const remaining = await admin.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname=ANY($1::text[])',
      [[abandoned.name, running.name]],
    )
    assert.deepEqual(
      remaining.rows.map((row) => row.datname),
      [running.name],
    )
  } finally {
    held.release()
    await running.dispose()
    await abandoned.pool.end()
    await admin.query(`DROP DATABASE IF EXISTS ${abandoned.name}`)
    await admin.end()
  }
})
