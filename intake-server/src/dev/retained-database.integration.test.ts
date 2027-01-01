import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { database } from '#/db/database.ts'
import { testAdminUrl } from '#test/support/database.ts'
import { createRetainedDatabase } from './retained-database.ts'

useSystemClock()

describe('retained-database', () => {
  test('a new database is migrated, and one dropped is gone', { timeout: 60000 }, async () => {
    const admin = database(testAdminUrl().toString(), 1)
    try {
      const db = await createRetainedDatabase(testAdminUrl())
      const found = async () =>
        (await admin.pool.query('SELECT 1 FROM pg_database WHERE datname=$1', [db.name])).rowCount
      let dropped = false
      try {
        assert.match(db.name, /^intake_dev_[a-f0-9]{32}$/)
        assert.strictEqual(new URL(db.url).pathname, `/${db.name}`)
        const latest = await db.pool.query('SELECT 1 FROM executor_deployment')
        assert.strictEqual(latest.rowCount, 0)
        assert.strictEqual(await found(), 1)
        await db.drop()
        dropped = true
        assert.strictEqual(await found(), 0)
      } finally {
        if (!dropped) {
          await db.drop()
        }
      }
    } finally {
      await admin.close()
    }
  })
})
