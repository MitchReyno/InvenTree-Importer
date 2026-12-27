import { randomInt, randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { assert, expect, test, type TestContext, describe } from 'vitest'
import { SupportedEffectConflict, SupportedEffectKind } from '@invimport/contracts'
import { testCleanup } from '@invimport/test-kit'
import type { Pool } from 'pg'
import { migrate } from '#/operations/migrate.service.ts'
import {
  adminPool,
  isolatedDatabase,
  migratedTemplateName,
  testAdminUrl,
} from '#test/support/database.ts'
import {
  STALE_ALLOCATION_POLICY,
  sweepStaleAllocations,
  withAdvisoryLock,
} from '#test/support/stale-allocations.ts'

describe('stale-allocations', () => {
  async function migrationFiles() {
    const names = await readdir(new URL('../../migrations/', import.meta.url))
    return names.filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name)).sort()
  }

  async function ownedDatabase(t: TestContext, options: { migrate?: boolean } = {}) {
    const db = await isolatedDatabase(options)
    testCleanup(t).after(() => db.dispose())
    return db
  }

  async function tableOid(pool: Pool, table: string) {
    const result = await pool.query<{ oid: number }>('SELECT $1::regclass::oid AS oid', [table])
    return result.rows[0].oid
  }

  async function storeId(pool: Pool) {
    const result = await pool.query<{ store_id: string }>(
      'SELECT store_id FROM media_store_identity',
    )
    return result.rows.map((row) => row.store_id)
  }

  test('migrated test databases are clones of one connection-refusing template', async (t) => {
    const first = await ownedDatabase(t)
    const second = await ownedDatabase(t)
    const admin = adminPool(testAdminUrl())
    testCleanup(t).after(() => admin.end())

    const applied = await first.pool.query<{ name: string }>(
      'SELECT name FROM schema_migration ORDER BY name',
    )
    assert.deepEqual(
      applied.rows.map((row) => row.name),
      await migrationFiles(),
    )
    // Separately migrated databases get new table OIDs; clones copy the template's.
    assert.strictEqual(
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

  // A migration that adds a value lists every earlier one again, so it can leave some out.
  test('the journal takes every effect kind and conflict the contract names', async (t) => {
    const { pool } = await ownedDatabase(t)
    for (const [constraint, values] of [
      ['executor_supported_operation_kind_check', SupportedEffectKind],
      ['executor_supported_conflict_reason_check', SupportedEffectConflict],
    ] as const) {
      const { rows } = await pool.query<{ rule: string }>(
        'SELECT pg_get_constraintdef(oid) AS rule FROM pg_constraint WHERE conname=$1',
        [constraint],
      )
      assert.sameMembers(
        [...rows[0]!.rule.matchAll(/'([a-z_]+)'/g)].map(([, value]) => value!),
        values.anyOf.map((value) => value.const),
        constraint,
      )
    }
  })

  test('each clone has its own immutable media store identity', async (t) => {
    const first = await ownedDatabase(t)
    const second = await ownedDatabase(t)

    const firstIds = await storeId(first.pool)
    const secondIds = await storeId(second.pool)
    assert.strictEqual(firstIds.length, 1)
    assert.strictEqual(secondIds.length, 1)
    assert.notStrictEqual(firstIds[0], secondIds[0])
    await expect(
      first.pool.query('UPDATE media_store_identity SET store_id = gen_random_uuid()'),
    ).rejects.toMatchObject({ code: '23000', message: 'immutable_authority' })
    assert.deepEqual(await storeId(first.pool), firstIds)
  })

  test('an unmigrated test database stays empty for historical-upgrade fixtures', async (t) => {
    const db = await ownedDatabase(t, { migrate: false })
    const table = await db.pool.query("SELECT to_regclass('public.schema_migration') AS name")
    assert.deepEqual(table.rows, [{ name: null }])
  })

  test('the production sweep only matches disposable test databases and other templates', () => {
    const testDatabase = new RegExp(STALE_ALLOCATION_POLICY.testDatabasePattern)
    const template = new RegExp(STALE_ALLOCATION_POLICY.templatePattern)
    const staging = new RegExp(STALE_ALLOCATION_POLICY.stagingPattern)
    const hex = '0123456789abcdef0123456789abcdef'

    assert.strictEqual(testDatabase.test(`intake_test_${hex}`), true)
    assert.strictEqual(template.test(`intake_template_${hex}`), true)
    assert.strictEqual(staging.test(`intake_template_${hex}_b0123abcd`), true)
    for (const kept of [`intake_restore_${hex}`, `intake_dev_${hex}`, 'intake_dev', 'inventree']) {
      const swept = testDatabase.test(kept) || template.test(kept) || staging.test(kept)
      assert.strictEqual(swept, false, kept)
    }
    assert.ok(STALE_ALLOCATION_POLICY.testDatabaseHours >= 72)
  })

  test('a socket or endpoint-overriding admin URL is refused before any connection', (t) => {
    const original = process.env.INTAKE_TEST_ADMIN_URL
    testCleanup(t).after(() => {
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

  /** Runs every cleanup in reverse order and reports all failures, so one cannot strand the rest. */
  function cleanupStack() {
    const steps: (() => Promise<void> | void)[] = []
    return {
      push(step: () => Promise<void> | void) {
        steps.push(step)
      },
      async run() {
        const failures: unknown[] = []
        for (const step of steps.reverse()) {
          try {
            await step()
          } catch (error) {
            failures.push(error)
          }
        }
        if (failures.length) {
          throw new AggregateError(failures, 'test_cleanup_failed')
        }
      },
    }
  }

  /** Exactly these names at zero age, so no other allocation is ever a candidate. */
  function scopedPolicy(names: { testDatabases?: string[]; staging?: string[] }) {
    const exactly = (list: string[] = []) => (list.length ? `^(${list.join('|')})$` : '^$')
    return {
      testDatabasePattern: exactly(names.testDatabases),
      testDatabaseHours: 0,
      templatePattern: '^$',
      templateDays: 0,
      stagingPattern: exactly(names.staging),
    }
  }

  test('the stale sweep drops old unconnected databases and keeps connected ones', async () => {
    const cleanup = cleanupStack()
    const disconnects: Error[] = []
    try {
      const admin = adminPool(testAdminUrl())
      cleanup.push(() => admin.end())
      // Created through this test's admin pool, so nothing else holds a connection to it.
      const abandoned = { name: `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}` }
      await admin.query(`CREATE DATABASE ${abandoned.name}`)
      cleanup.push(async () => {
        await admin.query(`DROP DATABASE IF EXISTS ${abandoned.name}`)
      })
      const running = await isolatedDatabase({ migrate: false })
      cleanup.push(() => running.dispose())
      const held = await running.pool.connect()
      held.on('error', (error) => disconnects.push(error))
      cleanup.push(() => held.release())

      const sweep = await sweepStaleAllocations(
        admin,
        await migratedTemplateName(),
        scopedPolicy({ testDatabases: [abandoned.name, running.name] }),
      )

      assert.deepEqual(sweep, { dropped: [abandoned.name], failures: [], templatesSkipped: false })
      const remaining = await admin.query<{ datname: string }>(
        'SELECT datname FROM pg_database WHERE datname=ANY($1::text[])',
        [[abandoned.name, running.name]],
      )
      assert.deepEqual(
        remaining.rows.map((row) => row.datname),
        [running.name],
      )
      assert.deepEqual(disconnects, [])
    } finally {
      await cleanup.run()
    }
  })

  test('the stale sweep drops an abandoned template staging database at any age', async () => {
    const cleanup = cleanupStack()
    try {
      const admin = adminPool(testAdminUrl())
      cleanup.push(() => admin.end())
      // Outside the production patterns, so another checkout's sweep never takes it first.
      const staging = `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}_building`
      await admin.query(`CREATE DATABASE ${staging} IS_TEMPLATE true`)
      cleanup.push(async () => {
        const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [staging])
        if (exists.rowCount) {
          await admin.query(`ALTER DATABASE ${staging} WITH IS_TEMPLATE false`)
          await admin.query(`DROP DATABASE ${staging}`)
        }
      })

      const sweep = await sweepStaleAllocations(
        admin,
        await migratedTemplateName(),
        scopedPolicy({ staging: [staging] }),
      )

      assert.deepEqual(sweep, { dropped: [staging], failures: [], templatesSkipped: false })
    } finally {
      await cleanup.run()
    }
  })

  test('the stale sweep drops an invalid database at any age but keeps a young valid one', async () => {
    const cleanup = cleanupStack()
    try {
      const admin = adminPool(testAdminUrl())
      cleanup.push(() => admin.end())
      // Outside the production patterns, so another checkout's sweep never takes them first.
      const invalid = `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}`
      const young = `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}`
      for (const name of [invalid, young]) {
        await admin.query(`CREATE DATABASE ${name}`)
        cleanup.push(async () => {
          await admin.query(`DROP DATABASE IF EXISTS ${name}`)
        })
      }
      // PostgreSQL 17 records an interrupted DROP DATABASE as datconnlimit = -2.
      await admin.query('UPDATE pg_database SET datconnlimit = -2 WHERE datname = $1', [invalid])

      const sweep = await sweepStaleAllocations(admin, await migratedTemplateName(), {
        ...scopedPolicy({ testDatabases: [invalid, young] }),
        testDatabaseHours: 1_000_000,
      })

      assert.deepEqual(sweep, { dropped: [invalid], failures: [], templatesSkipped: false })
      const remaining = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [young])
      assert.strictEqual(remaining.rowCount, 1)
    } finally {
      await cleanup.run()
    }
  })

  test('a failed statement inside a sweep section keeps its advisory lock', async () => {
    const cleanup = cleanupStack()
    try {
      const sweeper = adminPool(testAdminUrl())
      cleanup.push(() => sweeper.end())
      const observer = adminPool(testAdminUrl())
      cleanup.push(() => observer.end())
      // A random key below 2^31, so no other run shares it and pg_locks shows it as `objid`.
      const lock = randomInt(1, 2 ** 31)

      let sessionPid: number | undefined
      let holdersAfterFailure: number[] = []
      await withAdvisoryLock(sweeper, String(lock), async (session) => {
        const backend = await session.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        sessionPid = backend.rows[0].pid
        await expect(session.query('SELECT 1/0')).rejects.toMatchObject({ code: '22012' })
        const holders = await observer.query<{ pid: number }>(
          `
          SELECT pid FROM pg_locks
          WHERE locktype = 'advisory' AND granted AND classid = 0 AND objid = $1 AND objsubid = 1
        `,
          [lock],
        )
        holdersAfterFailure = holders.rows.map((row) => row.pid)
      })

      assert.deepEqual(holdersAfterFailure, [sessionPid])
    } finally {
      await cleanup.run()
    }
  })

  test('the stale sweep drops old templates but never the current one', async () => {
    const cleanup = cleanupStack()
    try {
      const admin = adminPool(testAdminUrl())
      cleanup.push(() => admin.end())
      // Outside the production patterns, so neither the shared template nor other runs are touched.
      const current = `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}`
      const old = `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}`
      for (const name of [current, old]) {
        await admin.query(`CREATE DATABASE ${name} IS_TEMPLATE true ALLOW_CONNECTIONS false`)
        cleanup.push(async () => {
          const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])
          if (exists.rowCount) {
            await admin.query(`ALTER DATABASE ${name} WITH IS_TEMPLATE false`)
            await admin.query(`DROP DATABASE ${name}`)
          }
        })
      }

      const policy = { ...scopedPolicy({}), templatePattern: `^(${current}|${old})$` }
      // Both are minutes old, so a one-day cutoff keeps them; the age check is what protects them.
      const young = await sweepStaleAllocations(admin, current, { ...policy, templateDays: 1 })
      assert.deepEqual(young, { dropped: [], failures: [], templatesSkipped: false })

      const sweep = await sweepStaleAllocations(admin, current, policy)

      assert.deepEqual(sweep, { dropped: [old], failures: [], templatesSkipped: false })
      const remaining = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [current])
      assert.strictEqual(remaining.rowCount, 1)
    } finally {
      await cleanup.run()
    }
  })

  test('a sweep that skips a busy template lock still drops test databases and leaves templates', async () => {
    const cleanup = cleanupStack()
    const disconnects: Error[] = []
    try {
      const admin = adminPool(testAdminUrl())
      cleanup.push(() => admin.end())
      const holder = adminPool(testAdminUrl())
      cleanup.push(() => holder.end())
      // An isolated key stands in for the template lock, so no real build is held up.
      const lock = String(randomInt(1, 2 ** 31))
      const held = await holder.connect()
      held.on('error', (error) => disconnects.push(error))
      cleanup.push(() => held.release(true))
      await held.query(`SELECT pg_advisory_lock(${lock})`)

      const testDatabase = `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}`
      const template = `intake_sweep_fixture_${randomUUID().replaceAll('-', '')}`
      await admin.query(`CREATE DATABASE ${testDatabase}`)
      cleanup.push(async () => {
        await admin.query(`DROP DATABASE IF EXISTS ${testDatabase}`)
      })
      await admin.query(`CREATE DATABASE ${template} IS_TEMPLATE true ALLOW_CONNECTIONS false`)
      cleanup.push(async () => {
        const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [template])
        if (exists.rowCount) {
          await admin.query(`ALTER DATABASE ${template} WITH IS_TEMPLATE false`)
          await admin.query(`DROP DATABASE ${template}`)
        }
      })

      const sweep = await sweepStaleAllocations(
        admin,
        await migratedTemplateName(),
        { ...scopedPolicy({ testDatabases: [testDatabase] }), templatePattern: `^${template}$` },
        { busyTemplateLock: 'skip', templateLock: lock },
      )

      assert.deepEqual(sweep, { dropped: [testDatabase], failures: [], templatesSkipped: true })
      const kept = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [template])
      assert.strictEqual(kept.rowCount, 1)
      assert.deepEqual(disconnects, [])
    } finally {
      await cleanup.run()
    }
  })
})
