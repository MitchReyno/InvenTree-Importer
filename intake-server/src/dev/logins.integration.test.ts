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

      const roles = await db.pool.query<{ restricted: boolean; limit: number }>(
        `SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole) AS restricted, rolconnlimit AS limit
         FROM unnest($1::text[]) WITH ORDINALITY AS made(name, position)
         JOIN pg_roles ON rolname = made.name ORDER BY position`,
        [made],
      )
      assert.isTrue(roles.rows.every(({ restricted }) => restricted))
      assert.deepEqual(
        Object.fromEntries(
          [...Object.keys(ACCESS), 'scheduler'].map((purpose, index) => [
            purpose,
            roles.rows[index]!.limit,
          ]),
        ),
        // Never below what the process holds open: check where it opens its pools before lowering one.
        { api: 10, processing: 5, media: 6, runner: 6, apply: 6, fake: 4, scheduler: 12 },
      )
    } finally {
      for (const name of made) {
        await db.pool.query(`DROP OWNED BY ${name} CASCADE`)
        await db.pool.query(`DROP ROLE ${name}`)
      }
      await db.dispose()
    }
  })

  /** A table of each area a process works in, which only that area's own grant covers. */
  const AREAS = {
    api: {
      ui_event: 'INSERT',
      access_session: 'INSERT',
      capture_source: 'INSERT',
      manual_prepare_command: 'INSERT',
      media_version: 'INSERT',
      processing_attempt: 'INSERT',
    },
    media: { media_version: 'INSERT', ui_event: 'INSERT', capture_source: 'SELECT' },
  }

  test('the web and media processes are granted every area they work in', async () => {
    const db = await isolatedDatabase()
    const made: string[] = []
    try {
      for (const [purpose, tables] of Object.entries(AREAS)) {
        const url = await provisionLogin(db.pool, db.url, purpose as LoginPurpose)
        const name = new URL(url).username
        made.push(name)
        for (const [table, privilege] of Object.entries(tables)) {
          const granted = await db.pool.query<{ granted: boolean }>(
            'SELECT has_table_privilege($1, $2, $3) AS granted',
            [name, table, privilege],
          )
          assert.isTrue(granted.rows[0]!.granted, `${purpose}: ${privilege} on ${table}`)
        }
      }
    } finally {
      for (const name of made) {
        await db.pool.query(`DROP OWNED BY ${name} CASCADE`)
        await db.pool.query(`DROP ROLE ${name}`)
      }
      await db.dispose()
    }
  })
})
