import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeLotWork } from '#test/support/fake-lot-work.ts'
import { stageJob } from './stage-work.service.ts'

useSystemClock()

const { lot: LOT, job: RESEARCH } = LOTS[0]!

describe('stage-work.service', () => {
  test('a stage’s work is its job’s current attempt, and a stage never queued has none', async () => {
    const client = await fakeLotWork().pool.connect()

    const research = await stageJob(client, BATCH, LOT, 'research')
    assert.deepInclude(research?.work, { jobId: RESEARCH, grouped: true })
    assert.isUndefined(await stageJob(client, BATCH, LOT, 'images'))
  })
})
