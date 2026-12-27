import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, vi, expect } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { processingFixture } from '#test/support/processing.ts'
import {
  prewarm,
  relax,
  restoreIdleExpiry,
  executeDatabaseQuery,
  queryDatabase,
  transaction,
} from '#/db/database.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { streams } from '#/db/schema.ts'

useSystemClock()

describe('database', () => {
  test('a relaxed pool gives its slots back before the next login, at the role limit', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const name = `intake_${randomUUID().replaceAll('-', '')}`
    const password = randomUUID()
    await fixture.db.pool.query(
      `CREATE ROLE ${name} LOGIN PASSWORD '${password}' CONNECTION LIMIT 4`,
    )
    const url = new URL(fixture.runner.url)
    url.username = name
    url.password = password
    const pool = new pg.Pool({ connectionString: url.toString(), max: 4, idleTimeoutMillis: 0 })
    pool.on('error', () => undefined)
    const other = new pg.Client({ connectionString: url.toString() })
    try {
      // The role's whole limit held, as a failed warmup leaves it.
      await prewarm(pool, 4)
      await relax(pool, 5000)
      // The very next login, with no retry, finds a slot.
      await other.connect()
      assert.strictEqual((await other.query('SELECT 1 AS one')).rows[0].one, 1)
    } finally {
      await other.end().catch(() => undefined)
      await pool.end()
      await fixture.db.pool.query(`DROP ROLE ${name}`)
    }
  })

  test('restoring idle expiry on a real pool lets its prewarmed idle clients close', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const pool = new pg.Pool({ connectionString: fixture.runner.url, max: 3, idleTimeoutMillis: 0 })
    pool.on('error', () => undefined)
    try {
      await prewarm(pool, 3)
      assert.strictEqual(pool.totalCount, 3)
      restoreIdleExpiry(pool, 50)
      await new Promise((resolve) => setTimeout(resolve, 400))
      assert.strictEqual(pool.totalCount, 0)
    } finally {
      await pool.end()
    }
  })

  test('pg-pool clears restoreIdleExpiry’s native timer handle when a prewarmed client is checked out', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const pool = new pg.Pool({ connectionString: fixture.runner.url, max: 1, idleTimeoutMillis: 0 })
    pool.on('error', () => undefined)
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    let client: pg.PoolClient | undefined
    try {
      await prewarm(pool, 1)
      restoreIdleExpiry(pool, 80)
      const internals = pool as unknown as {
        _idle: { client: pg.PoolClient; timeoutId?: NodeJS.Timeout }[]
      }
      const idleTimer = internals._idle[0]?.timeoutId
      assert.ok(
        idleTimer && typeof idleTimer.refresh === 'function',
        'expected native Timeout handle',
      )
      client = await pool.connect()
      assert.strictEqual(
        clearSpy.mock.calls.some(([handle]) => handle === idleTimer),
        true,
        'pg-pool must pass the native timeout handle to clearTimeout on checkout',
      )
      await new Promise((resolve) => setTimeout(resolve, 160))
      assert.strictEqual((await client.query('SELECT 1 AS one')).rows[0].one, 1)
      assert.strictEqual(pool.totalCount, 1)
    } finally {
      client?.release()
      await pool.end()
    }
  })

  describe('typed queries', () => {
    test('typed queries preserve borrowed-client rollback, exact bigint and driver failures', async () => {
      const db = await isolatedDatabase()
      try {
        const streamId = randomUUID()
        await expect(
          transaction(db.pool, async (client) => {
            await queryDatabase(client).insert(streams).values({
              id: streamId,
              streamKey: 'borrowed-connection',
              head: 9007199254740997n,
            })
            const visible = await client.query('SELECT head FROM ui_stream WHERE id=$1', [streamId])
            assert.deepEqual(visible.rows, [{ head: '9007199254740997' }])
            throw new Error('controlled_rollback')
          }),
        ).rejects.toThrow(/controlled_rollback/)
        const rolledBack = await db.pool.query('SELECT head FROM ui_stream WHERE id=$1', [streamId])
        assert.deepEqual(rolledBack.rows, [])

        await transaction(db.pool, async (client) => {
          await queryDatabase(client).insert(streams).values({
            id: streamId,
            streamKey: 'retained-connection',
            head: 0n,
          })
        })
        await expect(
          transaction(db.pool, (client) =>
            executeDatabaseQuery(
              queryDatabase(client).insert(streams).values({
                id: streamId,
                streamKey: 'duplicate-must-fail',
                head: 0n,
              }),
            ),
          ),
        ).rejects.toMatchObject({ code: '23505', constraint: 'ui_stream_pkey' })
      } finally {
        await db.dispose()
      }
    })
  })
})
