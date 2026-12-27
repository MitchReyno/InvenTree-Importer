import { ownedResources } from '@invimport/test-kit/owned'
import { startSessionToolServer } from './server.ts'
import { assert, test, describe } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { settleMatch } from '#test/support/lot-pipeline.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import { citations, inputOf, researchOutput } from '#test/support/stage-outputs.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import {
  MPN,
  RES_0144,
  matchFixture,
  operatorLots,
  readMatch,
  stageJobs,
  answer,
  openQuestion,
} from '#test/support/match-lots.ts'

useSystemClock()

describe('a host session’s datasheet address', () => {
  test('a host session filling only parameters is told a datasheet address is unavailable', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture(
      { after: own },
      {
        ...RES_0144,
        attachments: [{ pk: 4001, model_type: 'part', model_id: 144, comment: 'Datasheet' }],
      },
      'native-agent/3',
    )
    const settings = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (settings.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: 8,
        lots_per_session: { research: 1, images: 1 },
      }),
    )
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const question = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'fill_gaps_1'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const research = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.deepEqual(research.match!.mode, {
      stage: 'research',
      mode: 'gaps',
      fields: ['parameters'],
    })
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
      evidenceDelivery: 'inline',
    })
    own(() => server.close())
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note } = citations(manifest)
    const token = await running(fixture, research.attemptId)
    await withClients(async (open) => {
      const reply = await call(await open(server.url, token), 'propose', {
        proposal: researchOutput(a.id, manifest, {
          datasheet: { url: 'https://maker.example/r.pdf', pages: [1], sources: [note] },
        }),
      })
      assert.strictEqual(reply.error, 'web_source_unavailable', JSON.stringify(reply))
    })
  })
})
