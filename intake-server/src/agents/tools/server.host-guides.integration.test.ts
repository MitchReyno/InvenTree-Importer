import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import { stageJob } from '#test/support/stage-outputs.ts'

useSystemClock()

const HOST = 'native-agent/3'

describe('the guides a host session is served', () => {
  test('each stage’s host guide is served, without the web-only section', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, profileId: HOST })
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const images = await stageJob(batch, 'led 0603 red', 'images')
    await withClients(async (open) => {
      for (const attemptId of [batch.leadAttempt, research.attemptId, images.attemptId]) {
        const client = await open(batch.deps.toolUrl, await running(batch.fixture, attemptId))
        const listed = await call(client, 'read_guide', {})
        assert.strictEqual(listed.ok, true, JSON.stringify(listed))
        assert.ok(!listed.sections!.some((item) => item.section === 'nsn-and-data-books'))
      }
    })
  })
})
