import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { groupMembers } from './group-members.service.ts'

const [FIRST, SECOND] = [testId('a', 1), testId('a', 2)]
const job = (n: number) => testId('2', n)
const lot = (n: number) => testId('1', n)

/** The members `selectLotGroupMembers` answers, in the order it sorts them. */
function world(rows: unknown[][]) {
  const { pool, queries } = fakePool([
    { match: /from "processing_attempt_lot"/, reply: () => rows },
  ])
  return { members: (ids: string[]) => groupMembers(pool as unknown as PoolClient, ids), queries }
}

describe('group-members.service', () => {
  test('each group has its own lots, in the order they were read', async () => {
    const { members } = world([
      [FIRST, job(2), lot(2), 'running', 'active', false, true],
      [SECOND, job(3), lot(3), 'ready', 'active', true, true],
      [FIRST, job(1), lot(1), 'ready', 'released', false, false],
    ])

    const groups = await members([FIRST, SECOND])

    assert.deepEqual(groups.get(FIRST), [
      {
        jobId: job(2),
        lotId: lot(2),
        state: 'running',
        membership: 'active',
        held: false,
        current: true,
      },
      {
        jobId: job(1),
        lotId: lot(1),
        state: 'ready',
        membership: 'released',
        held: false,
        current: false,
      },
    ])
    assert.lengthOf(groups.get(SECOND)!, 1)
  })

  test('no attempts ask nothing', async () => {
    const { members, queries } = world([])

    assert.strictEqual((await members([])).size, 0)
    assert.lengthOf(queries, 0)
  })

  test('a member without a lot breaks its group', async () => {
    const { members } = world([[FIRST, job(1), null, 'running', 'active', false, true]])

    await expect(members([FIRST])).rejects.toMatchObject({
      code: 'agent_session_binding_invalid',
      statusCode: 503,
    })
  })
})
