import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { database } from '#/db/database.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { provisionLogin, type LoginPurpose } from './logins.ts'

useSystemClock()

describe('logins', () => {
  /** A table each process reads, and one it has no part in. */
  const ACCESS: Record<Exclude<LoginPurpose, 'scheduler'>, { reads: string; refused: string }> = {
    api: { reads: 'manual_review', refused: 'fake_login_probe' },
    processing: { reads: 'processing_attempt', refused: 'manual_approval' },
    media: { reads: 'media_batch', refused: 'manual_approval' },
    runner: { reads: 'manual_dispatch', refused: 'fake_login_probe' },
    apply: { reads: 'executor_deployment', refused: 'fake_login_probe' },
    fake: { reads: 'fake_login_probe', refused: 'executor_deployment' },
  }

  test('each process connects as its own role and reaches only its own tables', async () => {
    const db = await isolatedDatabase()
    const made: string[] = []
    try {
      await db.pool.query('CREATE TABLE fake_login_probe(id integer PRIMARY KEY)')
      for (const [purpose, { reads, refused }] of Object.entries(ACCESS)) {
        const url = await provisionLogin(db.pool, db.url, purpose as LoginPurpose)
        made.push(new URL(url).username)
        const own = database(url, 1)
        try {
          await own.pool.query(`SELECT 1 FROM ${reads} LIMIT 1`)
          await expect(own.pool.query(`SELECT 1 FROM ${refused}`), purpose).rejects.toThrow(
            /permission denied/,
          )
        } finally {
          await own.close()
        }
      }

      const scheduler = await provisionLogin(db.pool, db.url, 'scheduler')
      made.push(new URL(scheduler).username)
      const own = database(scheduler, 1)
      try {
        await own.pool.query('CREATE SCHEMA scheduler_probe')
        await expect(own.pool.query('SELECT 1 FROM manual_review')).rejects.toThrow(
          /permission denied/,
        )
      } finally {
        await own.close()
      }

      const roles = await db.pool.query<{ restricted: boolean }>(
        `SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole) AND rolconnlimit > 0 AS restricted
         FROM pg_roles WHERE rolname = ANY ($1)`,
        [made],
      )
      assert.deepEqual(
        roles.rows.map(({ restricted }) => restricted),
        made.map(() => true),
      )
    } finally {
      for (const name of made) {
        await db.pool.query(`DROP OWNED BY ${name} CASCADE`)
        await db.pool.query(`DROP ROLE ${name}`)
      }
      await db.dispose()
    }
  })
})
