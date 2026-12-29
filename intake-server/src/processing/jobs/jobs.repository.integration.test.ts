import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import {
  insertLeadJob,
  selectAnyBatchJob,
  selectBatchJobPairs,
  selectJobStages,
  selectLeadJobOfBatch,
  selectResearchJobOfLot,
  selectResearchJobsOfLots,
  selectUnclaimedJobs,
} from './jobs.repository.ts'

useSystemClock()

describe('jobs.repository', () => {
  test('finds a batch’s jobs by lot, stage and state', async (t) => {
    const fixture = await manualFixture({ processing: true })
    testCleanup(t).after(() => fixture.dispose())
    const { batch, a, b } = await fixture.seedCapture()
    await transaction(fixture.api.pool, async (client) => {
      assert.deepEqual(await selectAnyBatchJob(client, batch.id), [])
      const add = async (
        subjectId: string,
        stage: 'research' | 'images',
        state: 'unclaimed' | 'cancelled' = 'unclaimed',
      ) => {
        const id = randomUUID()
        const unclaimedSince = state === 'unclaimed' ? new Date() : null
        await insertLeadJob(client, {
          id,
          batchId: batch.id,
          subjectId,
          stage,
          state,
          unclaimedSince,
        })
        return id
      }
      const research = await add(a.id, 'research')
      const images = await add(a.id, 'images')
      const other = await add(b.id, 'research', 'cancelled')

      const ofLot = await selectResearchJobOfLot(client, a.id)
      assert.deepEqual(ofLot.rows, [{ id: research }])
      const ofLots = async (lots: string[]) =>
        (await selectResearchJobsOfLots(client, lots)).rows.map((row) => row.id).sort()
      assert.deepEqual(await ofLots([a.id, b.id]), [research, other].sort())
      assert.deepEqual(await ofLots([b.id]), [other])
      assert.deepEqual(await ofLots([]), [])
      assert.deepEqual((await selectLeadJobOfBatch(client, batch.id)).rows, [])

      assert.deepEqual(await selectJobStages(client, [images]), [{ id: images, stage: 'images' }])
      assert.lengthOf(await selectBatchJobPairs(client, batch.id), 3)
      const unclaimed = await selectUnclaimedJobs(client, batch.id)
      assert.deepEqual(unclaimed.map((job) => job.id).sort(), [research, images].sort())
    })
  })
})
