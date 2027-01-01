import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { database } from '#/db/database.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { PROCESSING_CONNECTION_LIMIT } from '#/agents/raw-output/storage.service.ts'
import { ensureServerLogin, raiseConnectionLimit } from '#/dev/connection-limit.ts'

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
      assert.strictEqual(PROCESSING_CONNECTION_LIMIT, 5)
      assert.strictEqual(limits.get(names.narrow), PROCESSING_CONNECTION_LIMIT)
      assert.strictEqual(limits.get(names.wide), PROCESSING_CONNECTION_LIMIT + 1)
      assert.strictEqual(limits.get(names.unlimited), -1)
    } finally {
      for (const name of Object.values(names)) {
        await db.pool.query(`DROP ROLE IF EXISTS ${name}`)
      }
      await db.dispose()
    }
  })
  test('a server login made at a lower limit gets room, and keeps its password', async () => {
    const db = await isolatedDatabase({ migrate: false })
    const name = `intake_${randomUUID().replaceAll('-', '')}`
    const url = new URL(db.url)
    url.username = name
    url.password = randomUUID()
    try {
      await ensureServerLogin(db.pool, name, url.password, 1)
      await ensureServerLogin(db.pool, name, 'another', 2)
      const login = database(url.toString(), 2)
      try {
        const both = await Promise.allSettled([login.pool.connect(), login.pool.connect()])
        both.forEach((checkout) => checkout.status === 'fulfilled' && checkout.value.release())
        assert.deepEqual(
          both.map(({ status }) => status),
          ['fulfilled', 'fulfilled'],
        )
      } finally {
        await login.close()
      }
    } finally {
      await db.pool.query(`DROP ROLE IF EXISTS ${name}`)
      await db.dispose()
    }
  })
})
