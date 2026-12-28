import { useSystemClock } from '#test/support/clocks.ts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import type { Pool, PoolClient } from 'pg'
import { nextWriteKey, transaction } from '#/db/database.ts'

useSystemClock()

/** A pool that hands out one client every time, as a pool of one does. */
function oneClient() {
  const client = {
    query: async () => ({ rows: [], rowCount: 0 }),
    on: () => undefined,
    removeListener: () => undefined,
    release: () => undefined,
  } as unknown as PoolClient
  return { client, pool: { connect: async () => client } as unknown as Pool }
}

describe('database.write-key', () => {
  test('calls in one transaction differ by ordinal, and transactions by their first part', async () => {
    const { pool } = oneClient()
    const keys = () =>
      transaction(pool, async (client) => [nextWriteKey(client), nextWriteKey(client)])
    const [first, second] = [await keys(), await keys()]
    const [one, two] = [first, second].map((pair) => pair.map((key) => key.split(':')))
    assert.deepEqual(
      one.map(([, ordinal]) => ordinal),
      ['1', '2'],
    )
    assert.deepEqual(
      two.map(([, ordinal]) => ordinal),
      ['1', '2'],
    )
    assert.strictEqual(one[0][0], one[1][0])
    assert.notStrictEqual(one[0][0], two[0][0])
  })

  test('a client has no key once its transaction has ended, however it ended', async () => {
    const { client, pool } = oneClient()
    await transaction(pool, async (open) => nextWriteKey(open))
    assert.throws(() => nextWriteKey(client), 'write_key_outside_transaction')
    const failed = transaction(pool, async () => {
      throw new Error('refused')
    })
    await expect(failed).rejects.toThrow('refused')
    assert.throws(() => nextWriteKey(client), 'write_key_outside_transaction')
  })

  test('a client no transaction opened has none', async () => {
    const outside = await fakePool([]).pool.connect()
    assert.throws(() => nextWriteKey(outside), 'write_key_outside_transaction')
  })
})
