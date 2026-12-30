import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { staleAmendments, staleBehind, staleOpening } from './amendment-currentness.service.ts'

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

  test('a lot stands on the amendments merged into its identity and the one that opened its question', async () => {
    const question = testId('8', 1)
    const { pool } = fakePool([
      {
        match: 'WITH RECURSIVE scoped',
        reply: ([, ids]) =>
          (ids as string[]).filter((id) => id === STALE).map((id) => ({ root: id, id })),
      },
      { match: 'AS moved', reply: ([ids]) => [{ moved: (ids as string[]).includes(MOVED) }] },
      {
        match: 'processing_identity_work_settlement WHERE question_id=$1',
        reply: ([id]) => (id === question ? [{ proposal_id: MOVED }] : []),
      },
    ])
    const client = pool as unknown as PoolClient
    const behind = (amendments: string[], questionId: string | null) =>
      staleBehind(client, {
        identity: { kind: 'operator', revision: '1', amendments },
        questionId,
      })
    assert.deepEqual(await behind([CURRENT, STALE], question), [STALE, MOVED])
    assert.deepEqual(await behind([CURRENT, MOVED], question), [MOVED])
    assert.deepEqual(await behind([CURRENT], null), [])
    assert.deepEqual(await staleOpening(client, testId('8', 2)), [])
  })
})
