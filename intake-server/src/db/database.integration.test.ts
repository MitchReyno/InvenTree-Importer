import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { processingFixture } from '#test/support/processing.ts'
import { prewarm, relax, restoreIdleExpiry } from '#/db/database.ts'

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
})
