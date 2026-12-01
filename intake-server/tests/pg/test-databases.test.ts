import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Pool } from 'pg'
import { migrate } from '#/operations/migrate.ts'
import { isolatedDatabase, migratedTemplateName, testAdminUrl } from '../support/database.ts'
import { sweepStaleAllocations } from '../support/stale-allocations.ts'

async function migrationFiles() {
  const names = await readdir(new URL('../../migrations/', import.meta.url))
  return names.filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name)).sort()
}

test('a migrated test database is a clone of a connection-refusing template holding every migration', async () => {
  const db = await isolatedDatabase()
  const admin = new Pool({ connectionString: testAdminUrl().toString(), max: 1 })
  try {
    const applied = await db.pool.query<{ name: string }>(
      'SELECT name FROM schema_migration ORDER BY name',
    )
    assert.deepEqual(
      applied.rows.map((row) => row.name),
      await migrationFiles(),
    )
    await migrate(db.pool)

    const template = await admin.query<{ datistemplate: boolean; datallowconn: boolean }>(
      'SELECT datistemplate, datallowconn FROM pg_database WHERE datname=$1',
      [await migratedTemplateName()],
    )
    assert.deepEqual(template.rows, [{ datistemplate: true, datallowconn: false }])
  } finally {
    await admin.end()
    await db.dispose()
  }
})

test('an unmigrated test database stays empty for historical-upgrade fixtures', async () => {
  const db = await isolatedDatabase({ migrate: false })
  try {
    const table = await db.pool.query("SELECT to_regclass('public.schema_migration') AS name")
    assert.deepEqual(table.rows, [{ name: null }])
  } finally {
    await db.dispose()
  }
})

test('the stale sweep keeps fresh databases, the current template and roles while tests run', async () => {
  // Pools connect lazily, so this database has no connection until it is queried.
  const fresh = await isolatedDatabase({ migrate: false })
  const admin = new Pool({ connectionString: testAdminUrl().toString(), max: 1 })
  const orphan = `intake_${randomUUID().replaceAll('-', '')}`
  // Migrated, so the current template exists whatever order the tests run in.
  const running = await isolatedDatabase()
  try {
    await running.pool.query('SELECT 1')
    await admin.query(`CREATE ROLE ${orphan} NOLOGIN`)
    const template = await migratedTemplateName()

    const sweep = await sweepStaleAllocations(admin, template)

    assert.equal(sweep.rolesSkipped, true)
    const kept = await admin.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname=ANY($1::text[]) ORDER BY datname',
      [[fresh.name, template]],
    )
    assert.deepEqual(
      kept.rows.map((row) => row.datname),
      [fresh.name, template].sort(),
    )
    const role = await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [orphan])
    assert.equal(role.rowCount, 1)
  } finally {
    await admin.query(`DROP ROLE IF EXISTS ${orphan}`)
    await admin.end()
    await running.dispose()
    await fresh.dispose()
  }
})
