import type { PoolClient } from 'pg'
import type { MatchIdentityDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { PROPOSAL } from '#test/support/match-results.ts'
import { droppedBy, staleAmendments, withoutStaleAmendments } from './stale-amendments.service.ts'

const [STALE, MOVED, CURRENT] = [1, 2, 3].map((n) => testId('7', n)) as [string, string, string]
const examine: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }

/** STALE has a stale row; MOVED relies on an output whose Match outcome its lot moved on from. */
function client() {
  return fakePool([
    {
      match: 'WITH RECURSIVE scoped',
      reply: ([, ids]) =>
        (ids as string[]).filter((id) => id === STALE).map((id) => ({ root: id, id })),
    },
    { match: 'AS moved', reply: ([ids]) => [{ moved: (ids as string[]).includes(MOVED) }] },
  ]).pool as unknown as PoolClient
}

describe('stale-amendments.service', () => {
  test('an amendment is stale by its own row or by what it relies on, and none are read for none', async () => {
    assert.deepEqual(await staleAmendments(client(), [CURRENT, MOVED, STALE]), [MOVED, STALE])
    assert.deepEqual(await staleAmendments(fakePool([]).pool as unknown as PoolClient), [])
  })

  test('an identity keeps its base, its notes and its current amendments', async () => {
    const identity = { ...examine, amendments: [STALE, CURRENT], notes: [MOVED] }
    assert.deepEqual(await withoutStaleAmendments(client(), identity), {
      ...identity,
      amendments: [CURRENT],
    })
    assert.deepEqual(
      await withoutStaleAmendments(client(), { ...examine, amendments: [STALE] }),
      examine,
    )
    const current = { ...examine, amendments: [CURRENT] }
    assert.strictEqual(await withoutStaleAmendments(client(), current), current)
  })

  test('only a stale amendment left out on the same base was dropped', async () => {
    const before = { ...examine, amendments: [STALE, MOVED, CURRENT] }
    assert.deepEqual(await droppedBy(client(), before, { ...examine, amendments: [MOVED] }), [
      STALE,
    ])
    assert.deepEqual(await droppedBy(client(), before, { kind: 'operator', revision: '1' }), [])
    assert.deepEqual(
      await droppedBy(client(), before, { kind: 'examine', proposal_id: testId('b', 9) }),
      [],
    )
  })
})
