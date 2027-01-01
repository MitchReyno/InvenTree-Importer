import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { isolatedDatabase } from '#test/support/database.ts'
import { queryDatabase } from './database.ts'
import { readTransaction } from './read-transaction.ts'
import { targets } from './schema.ts'

describe('readTransaction on PostgreSQL', () => {
  test('its answers are the ones PostgreSQL gave first, through SQL and Drizzle, and it cannot write', async (t) => {
    const db = await isolatedDatabase()
    testCleanup(t).after(() => db.dispose())
    await db.pool.query('CREATE TABLE note(id int, value jsonb, bytes bytea)')
    await db.pool.query(`INSERT INTO note VALUES (1, '{"tags":["a"]}', '\\x01')`)

    await readTransaction(db.pool, async (client) => {
      const read = () => client.query('SELECT value, bytes FROM note WHERE id=$1', [1])
      const before = await read()
      await db.pool.query(`UPDATE note SET value='{"tags":["b"]}'`)
      assert.deepEqual((await read()).rows, before.rows)
      // Another statement sees the same snapshot, so a kept answer never disagrees with a new one.
      const fresh = await client.query('SELECT value, bytes FROM note')
      assert.deepEqual(fresh.rows, before.rows)

      const drizzled = () => queryDatabase(client).select({ id: targets.id }).from(targets)
      assert.deepEqual(await drizzled(), await drizzled())
    })
    await expect(
      readTransaction(db.pool, (client) => client.query('DELETE FROM note')),
    ).rejects.toThrow('read-only transaction')
  })

  test('a read made again under another search path reads that path’s table', async (t) => {
    const db = await isolatedDatabase()
    testCleanup(t).after(() => db.dispose())
    await db.pool.query('CREATE TABLE public.note AS SELECT 1 AS id')
    await db.pool.query('CREATE SCHEMA hiding')
    await db.pool.query('CREATE TABLE hiding.note AS SELECT 2 AS id')

    await readTransaction(db.pool, async (client) => {
      const read = async () => (await client.query('SELECT id FROM note')).rows
      await client.query('SET LOCAL search_path = hiding')
      assert.deepEqual(await read(), [{ id: 2 }])
      await client.query('SAVEPOINT before_public')
      await client.query('SET LOCAL search_path = public')
      assert.deepEqual(await read(), [{ id: 1 }])
      await client.query('ROLLBACK TO SAVEPOINT before_public')
      assert.deepEqual(await read(), [{ id: 2 }])
    })
  })
})
