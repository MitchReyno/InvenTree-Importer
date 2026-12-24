import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSelectionDto } from '@invimport/contracts'
import type { TestHooks } from '@invimport/test-kit'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { singleProvider } from '#test/support/agent-settings.ts'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { leadSession } from '#test/support/sessions.ts'
import { citations, researchOutput, stageJob } from '#test/support/stage-outputs.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { checkMatches } from '#/processing/match/match.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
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

  /** Runs `act` while the fake CLI in `directory` holds its admission, then lets it go on. */
  async function landDuring(directory: string, act: () => Promise<void>, signal: AbortSignal) {
    await vi.waitFor(() => access(join(directory, 'admission-held')), { timeout: 20_000 })
    try {
      signal.throwIfAborted()
      await act()
    } finally {
      await writeFile(join(directory, 'admit'), '')
    }
  }

  /** A formed host batch, and a way to run its queued sessions on the host's own driver. */
  async function hostBatch(t: TestHooks, provider: 'claude' | 'codex') {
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
    const turn = async (
      attemptId: string,
      mode: 'normal' | 'image-echo' | 'extra-tool' | 'resource-listings' | 'named-listings',
      /** Lands once the CLI has started and is being admitted, before it is sent anything. */
      duringAdmission?: () => Promise<void>,
      settings: Record<string, unknown> = {},
    ) => {
      const session = await fixture.db.pool.query<{ job: string }>(
        'SELECT job_id AS job FROM processing_attempt WHERE id=$1',
        [attemptId],
      )
      const directory = join(stateRoot, 'sessions', session.rows[0].job)
      const log = join(stateRoot, `${attemptId}.log`)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await writeFile(
        join(directory, 'fake-session.json'),
        JSON.stringify({
          ...settings,
          mode,
          log,
          ...(duringAdmission ? { admission: { subtype: 'mcp_status', release: 'admit' } } : {}),
        }),
      )
      const landed =
        duringAdmission &&
        ownedTask(own, (signal) => landDuring(directory, duringAdmission, signal))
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
      await landed
      const events = (await readFile(log, 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event: string; tools?: string[] })
      return { outcome, events }
    }
    return { batch, agent, turn }
  }

  for (const mode of ['resource-listings', 'named-listings'] as const) {
    test(
      `codex: a turn that lists MCP resources goes on to publish (${mode})`,
      { timeout: 120_000 },
      async (t) => {
        const { batch, turn } = await hostBatch(t, 'codex')
        const research = await stageJob(batch, '16 mhz crystal', 'research')
        // The lot's own input: the attempt's is the first lot of its group.
        const sealed = await batch.fixture.db.pool.query<{ bytes: Buffer; digest: Buffer }>(
          `SELECT i.manifest_bytes AS bytes, i.manifest_digest AS digest
           FROM processing_attempt_lot m JOIN processing_input i ON i.id=m.input_id
           WHERE m.attempt_id=$1 AND m.job_id=$2`,
          [research.attemptId, research.jobId],
        )
        const manifest = decodeSessionInput(sealed.rows[0].bytes, sealed.rows[0].digest)
        assert.ok(manifest.schema_version === 'bench-intake-input/7')
        const { note } = citations(manifest)
        const proposal = researchOutput(research.lot.id, manifest, {
          description: { text: '16 MHz crystal.', sources: [note], confidence: 'high' },
        })
        const { outcome, events } = await turn(research.attemptId, mode, undefined, {
          proposal,
        })
        assert.strictEqual(outcome, 'finished', JSON.stringify(events))
        const published = await batch.fixture.db.pool.query(
          "SELECT 1 FROM agent_session_outbox WHERE session_id=$1 AND kind='proposal'",
          [research.attemptId],
        )
        assert.strictEqual(published.rowCount, 1, JSON.stringify(events))
      },
    )
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(
      `${provider}: each host stage session runs with its own tools and no others`,
      { timeout: 120_000 },
      async (t) => {
        const { batch, agent, turn } = await hostBatch(t, provider)
        const { fixture } = batch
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

    test(
      `${provider}: a host turn sends nothing when its opening or Match changed while its CLI started`,
      { timeout: 120_000 },
      async (t) => {
        const { batch, turn } = await hostBatch(t, provider)
        const { fixture } = batch
        const sentOpening = (events: { event: string }[]) =>
          events.some((event) => event.event === 'opening' || event.event === 'turn-start')
        const threadOf = async (attemptId: string) =>
          (
            await fixture.db.pool.query<{ id: string | null }>(
              'SELECT native_session_id AS id FROM agent_session WHERE attempt_id=$1',
              [attemptId],
            )
          ).rows[0].id

        const chatted = await stageJob(batch, '16 mhz crystal', 'images')
        const unsent = await turn(chatted.attemptId, 'normal', async () => {
          await submitSessionInbox(fixture.api.pool, {
            binding: fixture.config,
            lineageId: chatted.jobId,
            actorId: fixture.identity.actor,
            idempotencyKey: 'during-admission',
            kind: 'chat',
            payload: { text: 'One more thing.' },
          })
        })
        assert.strictEqual(unsent.outcome, 'queued', JSON.stringify(unsent.events))
        assert.ok(!sentOpening(unsent.events))
        // Nothing to resume: the next claim starts afresh, with an opening that counts the chat.
        assert.strictEqual(await threadOf(chatted.attemptId), null)
        const again = await turn(chatted.attemptId, 'normal')
        // Its outcome depends on whether the CLI took the chat before it finished.
        assert.ok(sentOpening(again.events), again.outcome)
        assert.ok(await threadOf(chatted.attemptId))

        // A two-lot Research group, both of whose lots the operator checks again.
        const held = await stageJob(batch, 'led 0603 red', 'research')
        const peer = await stageJob(batch, '16 mhz crystal', 'research')
        assert.strictEqual(peer.attemptId, held.attemptId)
        const stopped = await turn(held.attemptId, 'normal', async () => {
          await checkMatches(fixture.api.pool, fixture.config, batch.batchId, randomUUID(), {
            lot_ids: [held.lot.id, peer.lot.id],
          })
        })
        assert.strictEqual(stopped.outcome, 'queued', JSON.stringify(stopped.events))
        assert.ok(!sentOpening(stopped.events))
      },
    )
  }
})
