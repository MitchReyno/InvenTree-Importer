import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { heldAmendments } from './reads.service.ts'

describe('heldAmendments', () => {
  test('gives the IDs of the amendments Match holds in the batch', async () => {
    const [batch, held] = [testId('1', 1), testId('7', 1)]
    const { pool } = fakePool([
      {
        match: 'FROM public.processing_identity_work w',
        reply: ([id]) => (id === batch ? [{ proposal_id: held }] : []),
      },
    ])
    const client = pool as unknown as PoolClient

    assert.deepEqual([...(await heldAmendments(client, batch))], [held])
    assert.strictEqual((await heldAmendments(client, testId('1', 2))).size, 0)
  })
})
