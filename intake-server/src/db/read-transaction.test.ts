import type { QueryConfig } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { readTransaction } from './read-transaction.ts'

/** A pool answering every statement with its place in the order asked, and what it was sent. */
function countingPool() {
  let asked = 0
  const { pool, queries } = fakePool([
    {
      match: 'fails',
      reply: () => {
        throw new Error('statement_failed')
      },
    },
    {
      match: /./,
      reply: () => {
        asked += 1
        return [{ asked, tags: ['a'], at: new Date(0), bytes: Buffer.from('b') }]
      },
    },
  ])
  const sent = (text: string) => queries.filter((query) => query.text === text).length
  return { pool, sent }
}

describe('readTransaction', () => {
  test('a statement asked again with the same values is answered without asking', async () => {
    const { pool, sent } = countingPool()
    await readTransaction(pool, async (client) => {
      const [first, together] = await Promise.all([
        client.query('SELECT a WHERE id=$1', ['1']),
        client.query('SELECT a WHERE id=$1', ['1']),
      ])
      assert.deepEqual(first.rows, together.rows)
      assert.deepEqual((await client.query('SELECT a WHERE id=$1', ['1'])).rows, first.rows)
      assert.strictEqual(sent('SELECT a WHERE id=$1'), 1)

      await client.query('SELECT a WHERE id=$1', ['2'])
      await client.query('SELECT a WHERE id=$1', [2n])
      await client.query({ text: 'SELECT a WHERE id=$1', rowMode: 'array' } as QueryConfig, ['1'])
      assert.strictEqual(sent('SELECT a WHERE id=$1'), 4, 'other values and row shapes are asked')
    })
    assert.strictEqual(sent('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'), 1)
  })

  test('each caller owns its rows, down to their JSON values', async () => {
    const { pool } = countingPool()
    await readTransaction(pool, async (client) => {
      type Row = { tags: string[]; at: Date; bytes: Buffer }
      const changed = await client.query<Row>('SELECT a')
      changed.rows[0].tags.push('b')
      changed.rows[0].at.setTime(1)
      changed.rows[0].bytes.write('c')
      changed.rows.pop()
      const { rows } = await client.query<Row>('SELECT a')
      assert.deepEqual(rows[0].tags, ['a'])
      assert.deepEqual(rows[0].at, new Date(0))
      assert.deepEqual(rows[0].bytes, Buffer.from('b'))
    })
  })

  test('what a snapshot does not settle is asked each time', async () => {
    const { pool, sent } = countingPool()
    const statements = [
      'SELECT clock_timestamp()',
      'SELECT pg_advisory_xact_lock(1)',
      'SELECT pg_try_advisory_lock_shared(1)',
      "SELECT nextval('numbers')",
      'SELECT count(*) FROM pg_locks',
      "SELECT set_config('app.name', 'a', true)",
      "SELECT current_setting('app.name')",
      'SAVEPOINT here',
    ]
    await readTransaction(pool, async (client) => {
      for (const text of [...statements, ...statements]) {
        await client.query(text)
      }
    })
    for (const text of statements) {
      assert.strictEqual(sent(text), 2, text)
    }
  })

  test('a failed statement is asked again', async () => {
    const { pool, sent } = countingPool()
    await readTransaction(pool, async (client) => {
      await expect(client.query('SELECT fails')).rejects.toThrow('statement_failed')
      await expect(client.query('SELECT fails')).rejects.toThrow('statement_failed')
    })
    assert.strictEqual(sent('SELECT fails'), 2)
  })

  test('a setting in force is not made again until another or a rollback', async () => {
    const { pool, sent } = countingPool()
    const [ours, other] = ['SET LOCAL search_path = public', 'SET LOCAL search_path = other']
    await readTransaction(pool, async (client) => {
      for (const text of [ours, ours, other, ours, ours, 'ROLLBACK TO SAVEPOINT here', ours]) {
        await client.query(text)
      }
    })
    assert.strictEqual(sent(ours), 3)
    assert.strictEqual(sent(other), 1)
  })

  test('a rollback sent as an object also ends the setting', async () => {
    const { pool, sent } = countingPool()
    const ours = 'SET LOCAL search_path = public'
    await readTransaction(pool, async (client) => {
      await client.query({ text: ours })
      await client.query({ text: 'rollback to savepoint sp1' })
      await client.query(ours)
    })
    assert.strictEqual(sent(ours), 2)
  })

  test('nothing kept outlives a statement that could change it', async () => {
    const { pool, sent } = countingPool()
    const setting = 'SET LOCAL search_path = public'
    const configured = "SELECT set_config('search_path', 'other', true)"
    const changes = [
      setting,
      configured,
      'SELECT pg_advisory_xact_lock(1)',
      'UPDATE a SET b = 1',
      'SAVEPOINT here; SET LOCAL search_path = other',
      'RELEASE here; SELECT 1',
      'SELECT 1; SET LOCAL search_path = other',
      'ROLLBACK TO SAVEPOINT here',
    ]
    await readTransaction(pool, async (client) => {
      await client.query('SELECT a')
      for (const [index, change] of changes.entries()) {
        await client.query(change)
        await client.query('SELECT a')
        await client.query('SELECT a')
        assert.strictEqual(sent('SELECT a'), index + 2, change)
      }
      await client.query(setting)
      await client.query(configured)
      await client.query(setting)
    })
    assert.strictEqual(sent(setting), 3, 'a setting that may have changed is made again')
  })

  test('marking or dropping a savepoint, or repeating the setting in force, keeps the answers', async () => {
    const { pool, sent } = countingPool()
    const setting = 'SET LOCAL search_path = public'
    await readTransaction(pool, async (client) => {
      await client.query(setting)
      for (const text of ['SELECT a', 'SAVEPOINT here', 'RELEASE SAVEPOINT here', setting]) {
        await client.query(text)
        await client.query('SELECT a')
      }
    })
    assert.strictEqual(sent('SELECT a'), 1)
  })

  test('a setting overtaken while it is sent, or refused, is sent again', async () => {
    const { pool, sent } = countingPool()
    const [ours, other] = ['SET LOCAL search_path = public', 'SET LOCAL search_path = other']
    const refused = 'SET LOCAL fails = 1'
    await readTransaction(pool, async (client) => {
      await Promise.all([client.query(ours), client.query(other)])
      await client.query(ours)
      await Promise.all([client.query(other), client.query('ROLLBACK TO SAVEPOINT here')])
      await client.query(other)
      await expect(client.query(refused)).rejects.toThrow('statement_failed')
      await expect(client.query(refused)).rejects.toThrow('statement_failed')
    })
    assert.strictEqual(sent(ours), 2)
    assert.strictEqual(sent(other), 3)
    assert.strictEqual(sent(refused), 2)
  })
})
