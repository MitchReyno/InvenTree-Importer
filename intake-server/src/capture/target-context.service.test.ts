import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { requireCurrentTargetContext } from './target-context.service.ts'

const binding = { actorId: 'actor', targetId: 'target', targetContextId: 'now' }

describe('target-context.service', () => {
  test('only the current context passes; an older, missing or unset one is a conflict', async () => {
    const fence = (rows: unknown[][]) =>
      requireCurrentTargetContext(
        fakePool([{ match: 'from "target"', reply: () => rows }]).pool,
        binding,
      )

    assert.isUndefined(await fence([['now']]))
    for (const rows of [[['older']], [[null]], []]) {
      await expect(fence(rows)).rejects.toMatchObject({
        code: 'target_context_changed',
        statusCode: 409,
      })
    }
  })
})
