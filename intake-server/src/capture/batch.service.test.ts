import { fakePool } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { contextBatchIds } from './batch.service.ts'

const scope = {
  actorId: testId('a', 1),
  targetId: testId('a', 2),
  targetContextId: testId('a', 3),
}

describe('batch.service', () => {
  test('only the actor’s batches in its own target and context are its work', async () => {
    const batch = testId('a', 4)
    const { pool } = fakePool([
      {
        match: 'WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3',
        reply: ([actor, target, context]) =>
          actor === scope.actorId && target === scope.targetId && context === scope.targetContextId
            ? [{ id: batch }]
            : [],
      },
    ])

    assert.deepEqual(await contextBatchIds(pool, scope), [batch])
    for (const field of ['actorId', 'targetId', 'targetContextId'] as const) {
      assert.deepEqual(
        await contextBatchIds(pool, { ...scope, [field]: testId('a', 9) }),
        [],
        field,
      )
    }
  })
})
