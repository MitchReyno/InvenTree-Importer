import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { staleAmendments } from './amendment-currentness.service.ts'

const [STALE, MOVED, CURRENT] = [1, 2, 3].map((n) => testId('7', n)) as [string, string, string]

describe('amendment-currentness.service', () => {
  test('an amendment is stale by its own row or by what it relies on, and none are read for none', async () => {
    const { pool } = fakePool([
      { match: 'WITH RECURSIVE scoped', reply: () => [{ root: STALE, id: STALE }] },
      { match: 'AS moved', reply: ([ids]) => [{ moved: (ids as string[]).includes(MOVED) }] },
    ])
    const client = pool as unknown as PoolClient
    assert.deepEqual(await staleAmendments(client, [CURRENT, MOVED, STALE]), [MOVED, STALE])
    assert.deepEqual(await staleAmendments(fakePool([]).pool as unknown as PoolClient), [])
  })
})
