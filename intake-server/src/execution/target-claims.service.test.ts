import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { fakeExecutor, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { boundClaimRoot, requireWriterClaimLocation } from './target-claims.service.ts'

async function gate(t: TestHooks) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claim-gate-')))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('target-claims.service', () => {
  test('the first writer’s gate holds the target’s claim, and no other is accepted after it', async (t) => {
    const { targetId } = STOCK_PLAN
    const [first, second] = [await gate(t), await gate(t)]
    const { client, tables } = fakeExecutor()
    assert.isNull(await boundClaimRoot(client, targetId))

    await requireWriterClaimLocation(client, STOCK_PLAN, first)
    await requireWriterClaimLocation(client, STOCK_PLAN, first)

    assert.deepEqual(tables.executor_target_claim, [{ target_id: targetId, claim_root: first }])
    await expect(requireWriterClaimLocation(client, STOCK_PLAN, second)).rejects.toThrow(
      'writer_claim_location_mismatch',
    )
    assert.strictEqual(await boundClaimRoot(client, targetId), first)
  })
})
