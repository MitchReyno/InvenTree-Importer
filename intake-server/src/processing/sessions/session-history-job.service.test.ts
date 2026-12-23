import type { PoolClient } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { FAKE_BATCH, FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { jobsWithSessionHistory } from './session-history-job.service.ts'

describe('session-history-job.service', () => {
  test('names the jobs whose history can be read, asking only when there are jobs', async () => {
    const [kept, none] = [testId('2', 1), testId('2', 2)]
    const { pool, queries } = fakePool([
      {
        // `selectJobsWithSessionHistory`
        match: 'SELECT j.id FROM public.processing_job j',
        reply: ([ids]) => (ids as string[]).filter((id) => id === kept).map((id) => ({ id })),
      },
    ])
    const client = pool as unknown as PoolClient
    const config = FAKE_BINDING as unknown as ProcessingConfig

    const found = await jobsWithSessionHistory(client, config, FAKE_BATCH, [kept, none])

    assert.deepEqual([...found], [kept])
    assert.deepEqual(queries[0]!.values.slice(1), [
      FAKE_BATCH,
      FAKE_BINDING.actorId,
      FAKE_BINDING.targetId,
      FAKE_BINDING.targetContextId,
    ])
    assert.strictEqual((await jobsWithSessionHistory(client, config, FAKE_BATCH, [])).size, 0)
    assert.lengthOf(queries, 1)
  })
})
