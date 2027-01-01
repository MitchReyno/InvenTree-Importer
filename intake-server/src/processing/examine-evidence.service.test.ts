import type { PoolClient } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { FAKE_BATCH } from '#test/support/fake-media-batch.ts'
import { awaitingFirstExamine } from './examine-evidence.service.ts'

describe('examine-evidence.service', () => {
  test('a batch waits for its first Examine as the database answers of that batch', async () => {
    const { pool, queries } = fakePool([
      { match: 'AS waiting', reply: ([batch]) => [{ waiting: batch === FAKE_BATCH }] },
    ])
    const client = pool as unknown as PoolClient

    assert.isTrue(await awaitingFirstExamine(client, FAKE_BATCH))
    assert.isFalse(await awaitingFirstExamine(client, 'another batch'))
    assert.lengthOf(queries, 2)
  })
})
