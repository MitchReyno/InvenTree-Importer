import type { PoolClient } from 'pg'
import { ASKING_FIELDS } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { doubtfulBatches } from './reads.service.ts'

const SCOPE = { actorId: testId('a', 1), targetId: testId('a', 2), targetContextId: testId('a', 3) }

describe('reads.service', () => {
  test('doubtful batches are looked for by every field that can ask, apart from the open batch', async () => {
    const open = testId('b', 1)
    const other = { batch_id: testId('b', 2), head: '7' }
    const asked: unknown[] = []
    const { pool } = fakePool([
      {
        match: 'WITH record AS MATERIALIZED',
        reply: ([, , , fields, openBatchId]) => {
          asked.push([fields, openBatchId])
          return [other]
        },
      },
    ])
    const client = pool as unknown as PoolClient

    assert.deepEqual(await doubtfulBatches(client, SCOPE, open), [other])
    assert.deepEqual(await doubtfulBatches(client, SCOPE, undefined), [other])
    assert.deepEqual(asked, [
      [[...ASKING_FIELDS], open],
      [[...ASKING_FIELDS], null],
    ])
  })
})
