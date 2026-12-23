import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { readTargetAuthority } from './readiness.service.ts'

const TARGET = testId('b', 1)
const CONTEXT = testId('b', 2)

describe('readiness.service', () => {
  test('a target counts only while it is on the configured context', async () => {
    const { pool } = fakePool([
      {
        match: 'WHERE id=$1 AND current_context_id=$2',
        reply: ([id, context]) => (id === TARGET && context === CONTEXT ? [{ id }] : []),
      },
    ])
    const read = async (targetId: string, targetContextId: string) =>
      (await readTargetAuthority(pool, { targetId, targetContextId })).rowCount

    assert.strictEqual(await read(TARGET, CONTEXT), 1)
    assert.strictEqual(await read(TARGET, testId('b', 3)), 0)
    assert.strictEqual(await read(testId('b', 3), CONTEXT), 0)
  })
})
