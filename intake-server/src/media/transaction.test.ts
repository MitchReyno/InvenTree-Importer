import type { PoolClient } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { prepareMediaTransaction } from './transaction.ts'

describe('transaction', () => {
  test('one statement is run on the caller’s own client', async () => {
    const { pool, queries } = fakePool([{ match: 'SET LOCAL search_path', reply: () => [] }])

    await prepareMediaTransaction(pool as unknown as PoolClient)

    assert.lengthOf(queries, 1)
  })
})
