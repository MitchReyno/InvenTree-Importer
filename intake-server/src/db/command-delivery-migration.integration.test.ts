import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { migrate } from '#/operations/migrate.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'
import { seedJobRows } from '#test/support/job-rows.ts'

useSystemClock()

describe('command-delivery-migration', () => {
  const MIGRATION = '0135_drop_command_delivery.sql'

  test('a database from before it keeps its commands, and the schema DBOS made', async (t) => {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    const { pool } = db
    await migrateBefore(pool, MIGRATION)
    const identity = await seedAuthority(pool)
    await seedJobRows(
      { pool, identity },
      { stage: 'research', profileId: 'synthetic-session/1', manifest: { fixture: 'delivery' } },
    )
    await pool.query('INSERT INTO outbox(command_id) SELECT id FROM command')
    await pool.query('CREATE SCHEMA dbos; CREATE TABLE dbos.workflow_status(workflow_uuid text)')
    const kept = 'SELECT id,kind,handler_version,payload_bytes,payload_digest FROM command'
    const before = await pool.query(kept)

    await migrate(pool)

    assert.lengthOf(before.rows, 1)
    assert.deepEqual((await pool.query(kept)).rows, before.rows)
    const left = await pool.query<{ outbox: string | null; dbos: string | null }>(
      `SELECT to_regclass('public.outbox')::text AS outbox,
              to_regclass('dbos.workflow_status')::text AS dbos`,
    )
    assert.deepEqual(left.rows, [{ outbox: null, dbos: 'dbos.workflow_status' }])
    const columns = await pool.query<{ name: string }>(
      `SELECT column_name AS name FROM information_schema.columns
       WHERE table_schema='public' AND table_name='command'`,
    )
    const names = columns.rows.map(({ name }) => name)
    assert.notIncludeMembers(names, ['workflow_id'])
    assert.notIncludeMembers(names, ['queue_name'])
    assert.include(names, 'handler_version')
  })
})
