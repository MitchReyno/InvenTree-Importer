import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeProcessingRead } from '#test/support/fake-processing-read.ts'
import { processingService } from './processing.service.ts'

useSystemClock()

const never = () => {
  throw new Error('capture_locked')
}

describe('processing.service', () => {
  test('each read is of one moment, and writes nothing', async () => {
    const { config, pool, queries } = await fakeProcessingRead()
    const service = processingService(pool, config, never)
    const readOnly = async (read: () => Promise<unknown>) => {
      const from = queries.length
      const result = await read()
      const texts = queries.slice(from).map(({ text }) => text)
      assert.deepEqual(texts.slice(0, 2), [
        'BEGIN',
        'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
      ])
      assert.strictEqual(texts.at(-1), 'COMMIT')
      return result
    }

    assert.deepInclude(await readOnly(() => service.read(BATCH)), { batch_id: BATCH })
    assert.deepInclude(await readOnly(() => service.fieldQuestions(BATCH)), { batch_id: BATCH })
    assert.deepInclude(await readOnly(() => service.activity()), { truncated: false })
  })

  test('says whether each lot can start afresh, unless asked to leave sessions out', async () => {
    const { config, pool } = await fakeProcessingRead()
    const service = processingService(pool, config, never)

    const [whole, without] = [
      await service.read(BATCH),
      await service.read(BATCH, { sessions: false }),
    ]

    assert.deepEqual(whole.jobs[0]!.start_fresh, { allowed: true, settings_revision: '1' })
    assert.notProperty(without.jobs[0], 'start_fresh')
  })

  test('cancelling a waiting lot takes it out of the queue', async () => {
    const { config, job, pool } = await fakeProcessingRead()
    const { job: id } = LOTS[2]!

    await processingService(pool, config, never).cancel(BATCH, id, 'cancel', {
      expected_revision: String(job(id)!.revision),
    })

    assert.strictEqual(job(id)!.state, 'cancelled')
  })
})
