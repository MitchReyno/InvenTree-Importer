import type { PoolClient } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { digestLockKey } from './blob-digest.ts'
import { lockBlob, tryLockBlob } from './blob-locks.service.ts'

const DIGEST = 'f1'.repeat(32)

describe('blob-locks.service', () => {
  test('waiting for a blob and trying it take the same lock', async () => {
    let free = true
    const { pool, queries } = fakePool([
      { match: 'pg_try_advisory_xact_lock', reply: () => [{ locked: free }] },
      { match: 'pg_advisory_xact_lock', reply: () => [] },
    ])
    const client = pool as unknown as PoolClient

    await lockBlob(client, DIGEST)
    assert.isTrue(await tryLockBlob(client, DIGEST))
    free = false
    assert.isFalse(await tryLockBlob(client, DIGEST))

    const key = digestLockKey(DIGEST).toString()
    assert.deepEqual(
      queries.map(({ values }) => values),
      [[key], [key], [key]],
    )
  })
})
