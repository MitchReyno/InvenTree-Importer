import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import { database } from '#/db/database.ts'
import { grantFake } from '#/dev/fake-grants.ts'
import { isolatedDatabase, logTestRole } from '#test/support/database.ts'

useSystemClock()

describe('fake-grants', () => {
  test('the mock’s role uses the fake’s tables, views and sequences, and no other table', async () => {
    const db = await isolatedDatabase()
    const name = `intake_${randomUUID().replaceAll('-', '')}`
    const url = new URL(db.url)
    url.username = name
    url.password = randomUUID()
    logTestRole(name)
    await db.pool.query(`CREATE ROLE ${name} LOGIN PASSWORD '${url.password}'`)
    const own = database(url.toString())
    try {
      await db.pool.query(
        `CREATE TABLE fake_grant_probe(id serial PRIMARY KEY, name text);
         CREATE VIEW fake_grant_names AS SELECT name FROM fake_grant_probe`,
      )
      const names = () => own.pool.query('SELECT name FROM fake_grant_names')
      await expect(names()).rejects.toThrow(/permission denied/)
      await grantFake(db.pool, name)
      await own.pool.query("INSERT INTO fake_grant_probe(name) VALUES ('kept')")
      assert.deepEqual((await names()).rows, [{ name: 'kept' }])
      await expect(own.pool.query('SELECT 1 FROM executor_deployment')).rejects.toThrow(
        /permission denied/,
      )
    } finally {
      await own.close()
      await db.pool.query(`DROP OWNED BY ${name}`)
      await db.pool.query(`DROP ROLE ${name}`)
      await db.dispose()
    }
  })
})
