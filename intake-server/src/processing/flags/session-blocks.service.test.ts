import { captureSnapshot } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { FAKE_BATCH, FAKE_BINDING, fakeMediaBatch } from '#test/support/fake-media-batch.ts'
import { batchSessionBlocks } from './session-blocks.service.ts'

const CAPTURE = captureSnapshot({ id: FAKE_BATCH })
const ANY_JOB = /^select "id" from "processing_job"/

/** A job as the attempted-jobs read selects it, on its current attempt `now`. */
const attemptedJob = () => {
  const none = Buffer.alloc(0)
  const attempt = ['now', 'now', 'running', 'command', '1', none, none, 'processing/5', '1']
  return ['job', FAKE_BATCH, null, 'examine', '1', 'running', ...attempt]
}

async function blocksWith(routes: readonly Route[]) {
  const { pool, queries } = fakeMediaBatch({ lots: [], routes: [...routes] })
  const blocks = await batchSessionBlocks(await pool.connect(), FAKE_BINDING, CAPTURE)
  return { blocks: Object.fromEntries(blocks), queries }
}

describe('a batch’s session blocks', () => {
  test('its marked questions and problems are read for the batch and checked against its jobs', async () => {
    const { blocks, queries } = await blocksWith([
      { match: ANY_JOB, reply: () => [['job']] },
      { match: 'inner join "processing_lot_work"', reply: () => [attemptedJob()] },
      {
        match: 'public.processing_question',
        reply: () => [
          { job_id: 'job', attempt_id: 'now', lot_id: 'asked' },
          { job_id: 'job', attempt_id: 'before', lot_id: 'closed' },
        ],
      },
      { match: 'public.processing_lot_flag', reply: () => [{ lot_id: 'flagged' }] },
    ])
    assert.deepEqual(blocks, {
      asked: { question: true, problem: false },
      flagged: { question: false, problem: true },
    })
    const reads = queries.filter(({ text }) => /processing_(question|lot_flag)/.test(text))
    assert.deepEqual(
      reads.map((query) => query.values),
      [[FAKE_BATCH], [FAKE_BATCH]],
    )
  })

  test('a batch with no jobs reads neither, as a manual-only deployment’s role can’t', async () => {
    const { blocks, queries } = await blocksWith([{ match: ANY_JOB, reply: () => [] }])
    assert.isEmpty(blocks)
    assert.lengthOf(queries, 1)
  })
})
