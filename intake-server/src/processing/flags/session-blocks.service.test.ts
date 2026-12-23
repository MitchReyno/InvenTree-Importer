import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { batchSessionBlocks } from './session-blocks.service.ts'

describe('a batch’s session blocks', () => {
  test('its marked questions and problems are read for the batch and checked against its jobs', async () => {
    const { pool, queries } = fakePool([
      {
        match: 'public.processing_question',
        reply: () => [
          { job_id: 'job', attempt_id: 'now', lot_id: 'asked' },
          { job_id: 'job', attempt_id: 'before', lot_id: 'closed' },
        ],
      },
      { match: 'public.processing_lot_flag', reply: () => [{ lot_id: 'flagged' }] },
    ])
    const jobs = [{ id: 'job', state: 'running' as const, attempt_id: 'now' }]
    const blocks = await batchSessionBlocks(await pool.connect(), 'batch', jobs)
    assert.deepEqual(Object.fromEntries(blocks), {
      asked: { question: true, problem: false },
      flagged: { question: false, problem: true },
    })
    assert.deepEqual(
      queries.map((query) => query.values),
      [['batch'], ['batch']],
    )
  })
})
