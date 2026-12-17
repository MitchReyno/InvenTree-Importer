import { assert } from '@invimport/test-kit/assert'
import { expect, test } from 'vitest'

import { fakePool } from '../../../src/fake-pool.ts'

test('the fake pool answers its routes and records each query with where it ran', async () => {
  const fake = fakePool([
    { match: 'SELECT 1', reply: () => [{ one: 1 }] },
    { match: /^UPDATE batch/, reply: (values) => ({ rows: [], rowCount: values.length }) },
  ])
  const read = await fake.pool.query('SELECT 1 AS one')
  assert.deepEqual(read.rows, [{ one: 1 }])
  assert.strictEqual(read.rowCount, 1)

  assert.strictEqual(fake.pool.totalCount, 0)
  const client = await fake.pool.connect()
  assert.strictEqual(fake.pool.totalCount, 1)
  const write = await client.query('UPDATE batch SET title = $1 WHERE id = $2', ['A', 9])
  assert.strictEqual(write.rowCount, 2)
  client.release(true)

  assert.deepEqual(fake.queries, [
    { text: 'SELECT 1 AS one', values: [], on: 'pool' },
    { text: 'UPDATE batch SET title = $1 WHERE id = $2', values: ['A', 9], on: 0 },
  ])
  assert.deepEqual(fake.releases, [{ client: 0, discarded: true }])
  assert.deepEqual(fake.unknown, [])
})

test('the fake pool refuses SQL no route names, and keeps it even if the caller swallows it', async () => {
  const fake = fakePool([{ match: 'SELECT 1', reply: () => [] }])
  await expect(fake.pool.query('DELETE FROM batch')).rejects.toMatchObject({
    message: 'fake_pool_unknown_sql: DELETE FROM batch',
  })
  const client = await fake.pool.connect()
  await client.query({ text: 'DROP TABLE batch', values: [] }).catch(() => undefined)
  assert.deepEqual(fake.unknown, ['DELETE FROM batch', 'DROP TABLE batch'])
  // A known statement still answers after a refusal.
  assert.deepEqual((await client.query('SELECT 1')).rows, [])
})

test('a route that throws fails its query with that error', async () => {
  const denied = Object.assign(new Error('permission denied'), { code: '42501' })
  const fake = fakePool([
    {
      match: 'pg_notify',
      reply: () => {
        throw denied
      },
    },
  ])
  await expect(fake.pool.query('SELECT pg_notify($1, $2)', ['c', 'p'])).rejects.toThrow(denied)
  assert.strictEqual(fake.queries.length, 1)
  assert.deepEqual(fake.unknown, [])
})
