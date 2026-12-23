import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { FAKE_BATCH, FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { heldGroupLots, readSessionLots } from './session-lots.service.ts'

const CONFIG = FAKE_BINDING as unknown as ProcessingConfig
const [GROUP, PLAIN] = [testId('a', 1), testId('a', 2)]
const [FIRST, SECOND] = [testId('2', 1), testId('2', 2)]
const [LOT, OTHER_LOT] = [testId('1', 1), testId('1', 2)]

describe('session-lots.service', () => {
  test('a group’s lots come as it holds them, each with how the session goes on from it', async () => {
    const { pool } = fakePool([
      // `selectLotGroupMembers`: the second lot has left the group
      {
        match: /^select .* from "processing_attempt_lot" inner join "processing_job"/s,
        reply: () => [
          [GROUP, FIRST, LOT, 'running', 'active', true, true],
          [GROUP, SECOND, OTHER_LOT, 'ready', 'released', false, false],
        ],
      },
      // `selectContinuationFacts`, but for a job deleted since
      {
        match: 'SELECT v.attempt_id, v.job_id, a.batch_id',
        reply: ([attempts, jobs]) =>
          (attempts as string[]).flatMap((attempt_id, index) => {
            const job_id = (jobs as string[])[index]
            return job_id === FIRST
              ? [
                  {
                    attempt_id,
                    job_id,
                    batch_id: FAKE_BATCH,
                    session_state: 'running',
                    turn_count: '1',
                    attempt_state: 'running',
                    current_attempt_id: attempt_id,
                    paused: false,
                    archived: false,
                  },
                ]
              : []
          }),
      },
    ])

    const lots = await readSessionLots(pool as unknown as PoolClient, CONFIG, [GROUP, PLAIN])

    assert.deepEqual([...lots.keys()], [GROUP], 'a one-lot session has no entry')
    const [first, second] = lots.get(GROUP)!
    const { continuation, ...lot } = first!
    assert.deepEqual(lot, {
      job_id: FIRST,
      lot_id: LOT,
      state: 'running',
      membership: 'active',
      held: true,
    })
    assert.strictEqual(continuation!.action, 'running')
    assert.deepEqual(second, {
      job_id: SECOND,
      lot_id: OTHER_LOT,
      state: 'ready',
      membership: 'released',
      held: false,
    })
  })

  test('the lots Match holds are named by their jobs, for the operator’s batches', async () => {
    const { pool, queries } = fakePool([
      { match: /^select "processing_attempt_lot"\."job_id"/, reply: () => [[FIRST], [SECOND]] },
    ])

    const held = await heldGroupLots(pool as unknown as PoolClient, CONFIG, FAKE_BATCH)

    assert.deepEqual(held, [FIRST, SECOND])
    assert.includeMembers(queries[0]!.values as unknown[], [
      FAKE_BINDING.actorId,
      FAKE_BINDING.targetId,
      FAKE_BINDING.targetContextId,
      FAKE_BATCH,
    ])
  })
})
