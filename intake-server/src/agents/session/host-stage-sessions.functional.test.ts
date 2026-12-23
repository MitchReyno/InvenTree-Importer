import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSelectionDto } from '@invimport/contracts'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { singleProvider } from '#test/support/agent-settings.ts'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { leadSession } from '#test/support/sessions.ts'
import { stageJob } from '#test/support/stage-outputs.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import {
  runSessionTurn,
  STAGE_IMAGES_SESSION_TOOLS,
  STAGE_LEAD_SESSION_TOOLS,
  STAGE_RESEARCH_SESSION_TOOLS,
} from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('host-stage-sessions', () => {
  async function saveProvider(fixture: Fixture, agent: AgentSelectionDto) {
    const settings = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (settings.value as { revision: string }).revision,
        selection: agent,
        session_concurrency: 8,
        lots_per_session: { research: 2, images: 1 },
      }),
    )
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(
      `${provider}: each host stage session runs with its own tools and no others, and reads its photos`,
      { timeout: 120_000 },
      async (t) => {
        const own = ownedResources(t)
        const agent = {
          provider,
          authentication: 'api_key',
          model: `fake-${provider}-model`,
        } as const
        const batch = await formedBatch(t, {
          stageInputs: true,
          profileId: 'native-agent/3',
          lotsPerSession: { research: 2, images: 1 },
          beforeMatch: (fixture) => saveProvider(fixture, agent),
        })
        const { fixture } = batch
        const { stateRoot } = batch.deps.host
        const executable = join(stateRoot, 'provider.cjs')
        const source = await readFile(
          new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url),
          'utf8',
        )
        await writeFile(executable, `#!/usr/bin/env node\n${source}`, { mode: 0o700 })

        /** Runs one queued session on the host's own driver; its outcome and what its CLI logged. */
        const turn = async (attemptId: string, mode: 'image-echo' | 'extra-tool') => {
          const session = await fixture.db.pool.query<{ job: string }>(
            'SELECT job_id AS job FROM processing_attempt WHERE id=$1',
            [attemptId],
          )
          const directory = join(stateRoot, 'sessions', session.rows[0].job)
          const log = join(stateRoot, `${attemptId}.log`)
          await mkdir(directory, { recursive: true, mode: 0o700 })
          await writeFile(join(directory, 'fake-session.json'), JSON.stringify({ mode, log }))
          const outcome = await ownedTask(own, (signal) =>
            runSessionTurn(
              {
                ...batch.deps,
                drivers: undefined,
                host: {
                  codexExecutable: executable,
                  claudeExecutable: executable,
                  stateRoot,
                  env: {
                    PATH: process.env.PATH,
                    HOME: stateRoot,
                    OPENAI_API_KEY: 'synthetic-only',
                    ANTHROPIC_API_KEY: 'synthetic-only',
                  },
                },
              },
              attemptId,
              AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            ),
          )
          const events = (await readFile(log, 'utf8').catch(() => ''))
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { event: string; tools?: string[] })
          return { outcome, events }
        }

        const lead = await leadSession(fixture, await fixture.seedCapture(), {
          state: 'queued',
          profile: { id: 'native-agent/3', agent, settingsRevision: '1' },
        })
        const research = await stageJob(batch, '16 mhz crystal', 'research')
        const peer = await stageJob(batch, 'led 0603 red', 'research')
        assert.strictEqual(peer.attemptId, research.attemptId)
        const images = await stageJob(batch, '16 mhz crystal', 'images')
        for (const [attemptId, tools] of [
          [lead.attempt, STAGE_LEAD_SESSION_TOOLS],
          [research.attemptId, STAGE_RESEARCH_SESSION_TOOLS],
          [images.attemptId, STAGE_IMAGES_SESSION_TOOLS],
        ] as const) {
          const { outcome, events } = await turn(attemptId, 'image-echo')
          assert.strictEqual(outcome, 'finished', JSON.stringify(events))
          const listed = events.find((event) => event.event === 'tools-listed')
          assert.deepEqual([...(listed?.tools ?? [])].sort(), [...tools].sort())
          assert.ok(events.some((event) => event.event === 'opening'))
        }

        const widened = await stageJob(batch, 'led 0603 red', 'images')
        const refused = await turn(widened.attemptId, 'extra-tool')
        assert.strictEqual(refused.outcome, 'failed', JSON.stringify(refused.events))
        assert.ok(refused.events.some((event) => event.event === 'tools-listed'))
        assert.ok(!refused.events.some((event) => event.event === 'opening'))
      },
    )
  }
})
