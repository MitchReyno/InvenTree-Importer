import { useSystemClock } from '#test/support/clocks.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { isolatedDatabase } from '#test/support/database.ts'
import { PROCESSING_CONNECTION_LIMIT } from '#/agents/raw-output-storage.service.ts'
import { raiseConnectionLimit } from '#/dev/connection-limit.ts'
import { describe } from 'node:test'

useSystemClock()

describe('dev-connection-limit', () => {
  test('a processing role gets room for the raw output connection, and no limit is lowered', async () => {
    const db = await isolatedDatabase()
    const roles = { narrow: 4, wide: PROCESSING_CONNECTION_LIMIT + 1, unlimited: -1 }
    const names = Object.fromEntries(
      Object.keys(roles).map((key) => [key, `intake_${randomUUID().replaceAll('-', '')}`]),
    )
    try {
      for (const [key, limit] of Object.entries(roles)) {
        await db.pool.query(`CREATE ROLE ${names[key]} NOLOGIN CONNECTION LIMIT ${limit}`)
      }
      for (const name of Object.values(names)) {
        await raiseConnectionLimit(db.pool, name, PROCESSING_CONNECTION_LIMIT)
      }
      const after = await db.pool.query<{ rolname: string; rolconnlimit: number }>(
        'SELECT rolname, rolconnlimit FROM pg_roles WHERE rolname = ANY($1)',
        [Object.values(names)],
      )
      const limits = new Map(after.rows.map((row) => [row.rolname, row.rolconnlimit]))
      assert.equal(PROCESSING_CONNECTION_LIMIT, 5)
      assert.equal(limits.get(names.narrow), PROCESSING_CONNECTION_LIMIT)
      assert.equal(limits.get(names.wide), PROCESSING_CONNECTION_LIMIT + 1)
      assert.equal(limits.get(names.unlimited), -1)
    } finally {
      for (const name of Object.values(names)) {
        await db.pool.query(`DROP ROLE IF EXISTS ${name}`)
      }
      await db.dispose()
    }
  })
})
