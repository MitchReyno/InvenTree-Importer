import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { lockStockSource } from './source.service.ts'

describe('source.service', () => {
  const SOURCE = {
    targetId: testId('b', 1),
    sourceId: testId('b', 2),
    originalSourceKey: testId('b', 3),
  }
  const RUN = testId('b', 4)

  /** A connection to a target at revision 7 whose source was first kept under `originalKey`. */
  function kept(originalKey: string | null, revision: string | null = '7') {
    const locked: string[] = []
    const { pool } = fakePool([
      {
        match: 'from "target"',
        reply: () => {
          locked.push('target')
          return revision === null ? [] : [[revision]]
        },
      },
      { match: 'from "executor_source"', reply: () => (originalKey ? [[originalKey]] : []) },
      {
        match: 'insert into "executor_guard"',
        reply: () => {
          locked.push('guard')
          return []
        },
      },
      { match: 'from "executor_guard"', reply: () => [[RUN]] },
    ])
    return { client: pool as unknown as PoolClient, locked }
  }

  test('a source is locked after its target, and says which run holds it', async () => {
    const { client, locked } = kept(SOURCE.originalSourceKey)

    assert.deepEqual(await lockStockSource(client, SOURCE), {
      targetRevision: '7',
      activeRunId: RUN,
    })
    assert.deepEqual(locked, ['target', 'guard'])
  })

  test('an unknown target, or a source kept under another key, takes no guard', async () => {
    for (const [held, refusal] of [
      [kept(SOURCE.originalSourceKey, null), 'target_authority_missing'],
      [kept(null), 'original_source_authority_missing'],
      [kept(testId('b', 9)), 'original_source_authority_missing'],
    ] as const) {
      await expect(lockStockSource(held.client, SOURCE)).rejects.toThrow(refusal)
      assert.notInclude(held.locked, 'guard')
    }
  })
})
