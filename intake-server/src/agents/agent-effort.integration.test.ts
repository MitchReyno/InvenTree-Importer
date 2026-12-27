import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type AgentSettingsUpdateDto,
  type SessionHistoryDto,
  type SessionInputDto,
} from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { runSessionTurn, syntheticSessionDriver } from '#/agents/session/session-runner.service.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { transaction } from '#/db/database.ts'
import { reserveProcessingMedia } from '#/processing/media.service.ts'
import { createSessionAttempt } from '#/processing/sessions/session-attempts.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'

useSystemClock()

describe('agent-effort', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** Claude on as the default at High, Codex on with an API key at Medium; Research on Codex at Max. */
  function withEfforts(
    expected_revision: string,
    save_id: string = randomUUID(),
  ): AgentSettingsUpdateDto {
    return {
      page_save: 1,
      expected_revision,
      save_id,
      providers: {
        claude: {
          enabled: true,
          authentication: 'subscription',
          default_model: 'claude-opus-5-5',
          default_effort: 'high',
        },
        codex: {
          enabled: true,
          authentication: 'api_key',
          default_model: 'gpt-6.2-sol',
          default_effort: 'medium',
        },
      },
      default_provider: 'claude',
      stage_selections: { research: { provider: 'codex', model: 'gpt-6-luna', effort: 'max' } },
      stage_instructions: {},
      session_concurrency: 2,
      lots_per_session: { research: 5, images: 8 },
      new_batch_instructions: '',
      part_description_style: '',
      auto_tags_default: false,
      low_confidence: 'provisional',
      important_fields: ['quantity'],
      web: { public_pages: true, prefer_datasheets: true },
    }
  }

  /** The same choices with every effort on Default. */
  function withoutEfforts(expected_revision: string): AgentSettingsUpdateDto {
    const settings = withEfforts(expected_revision)
    const { default_effort: _claude, ...claude } = settings.providers.claude
    const { default_effort: _codex, ...codex } = settings.providers.codex
    return {
      ...settings,
      providers: { claude, codex },
      stage_selections: { research: { provider: 'codex', model: 'gpt-6-luna' } },
    }
  }

  async function queueLotAttempt(
    fixture: Fixture,
    capture: Awaited<ReturnType<Fixture['seedCapture']>>,
    lotId: string,
    stage: 'research' | 'images',
    profileId: 'native-agent/2' | 'synthetic-session/1' = 'native-agent/2',
  ) {
    return transaction(fixture.api.pool, async (client) => {
      const media = await reserveProcessingMedia(client, fixture.config, capture.batch, [lotId])
      const jobId = randomUUID()
      const attempt = await createSessionAttempt(
        client,
        fixture.config,
        profileId,
        capture.batch,
        { id: jobId, subject_id: lotId, stage },
        '1',
        media.get(lotId)!,
        null,
      )
      await client.query(
        `INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state)
       VALUES($1,$2,$3,$4,$5,'queued')`,
        [jobId, capture.batch.id, lotId, stage, attempt.attemptId],
      )
      return attempt
    })
  }

  async function sealedInput(fixture: Fixture, inputId: string): Promise<SessionInputDto> {
    const row = await fixture.db.pool.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
      'SELECT manifest_bytes,manifest_digest FROM processing_input WHERE id=$1',
      [inputId],
    )
    return decodeSessionInput(row.rows[0].manifest_bytes, row.rows[0].manifest_digest)
  }

  test('step and provider efforts save, read back and replay through the save receipts', async () => {
    const fixture = await processingFixture()
    try {
      const first = withEfforts('0')
      const saved = await saveAgentSettings(fixture.api.pool, fixture.config, first)
      const { page_save: _page, expected_revision: _revision, save_id: _saveId, ...fields } = first
      assert.deepEqual(saved, { revision: '1', ...fields })
      assert.deepEqual(await readAgentSettings(fixture.api.pool, fixture.config), saved)
      const stored = await fixture.db.pool.query<{ provider: string; default_effort: string }>(
        'SELECT provider,default_effort FROM agent_provider_settings ORDER BY provider',
      )
      assert.deepEqual(stored.rows, [
        { provider: 'claude', default_effort: 'high' },
        { provider: 'codex', default_effort: 'medium' },
      ])
      // A resend is answered from its receipt; the same save ID with another effort is refused.
      assert.deepEqual(await saveAgentSettings(fixture.api.pool, fixture.config, first), {
        save_id: first.save_id,
        revision: '1',
        replayed: true,
      })
      const changed = withEfforts('0', first.save_id)
      changed.providers.claude.default_effort = 'max'
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, changed),
      ).rejects.toMatchObject({
        message: 'save_receipt_mismatch',
      })
      // Default clears a saved effort.
      const cleared = await saveAgentSettings(fixture.api.pool, fixture.config, withoutEfforts('1'))
      const {
        page_save: _nextPage,
        expected_revision: _next,
        save_id: _nextId,
        ...clearedFields
      } = withoutEfforts('1')
      assert.deepEqual(cleared, { revision: '2', ...clearedFields })
      const nulls = await fixture.db.pool.query(
        'SELECT 1 FROM agent_provider_settings WHERE default_effort IS NOT NULL',
      )
      assert.strictEqual(nulls.rowCount, 0)
    } finally {
      await fixture.dispose()
    }
  })

  test('the column refuses an effort of the wrong shape, as the contract does', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, withEfforts('0'))
      await expect(
        fixture.db.pool.query(
          "UPDATE agent_provider_settings SET default_effort='High' WHERE provider='claude'",
        ),
      ).rejects.toMatchObject({ code: '23514' })
    } finally {
      await fixture.dispose()
    }
  })

  test('an attempt seals the effort saved when it was queued, paired with its model', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, withoutEfforts('0'))
      const capture = await fixture.seedCapture()
      const before = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
      await saveAgentSettings(fixture.api.pool, fixture.config, withEfforts('1'))
      const research = await queueLotAttempt(fixture, capture, capture.packetB.id, 'research')
      const images = await queueLotAttempt(fixture, capture, capture.packetB.id, 'images')
      assert.deepEqual((await sealedInput(fixture, before.inputId)).agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
      })
      assert.deepEqual((await sealedInput(fixture, research.inputId)).agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
        effort: 'max',
      })
      // Images is on Default: the default provider's model with that provider's effort.
      assert.deepEqual((await sealedInput(fixture, images.inputId)).agent, {
        provider: 'claude',
        authentication: 'subscription',
        model: 'claude-opus-5-5',
        effort: 'high',
      })
      // A later save leaves both sealed attempts as they were.
      await saveAgentSettings(fixture.api.pool, fixture.config, withoutEfforts('2'))
      assert.strictEqual((await sealedInput(fixture, research.inputId)).agent?.effort, 'max')
    } finally {
      await fixture.dispose()
    }
  })

  function teardown(t: TestHooks) {
    const steps: (() => Promise<unknown>)[] = []
    testCleanup(t).after(async () => {
      const failures: unknown[] = []
      for (const step of steps.reverse()) {
        try {
          await step()
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length) {
        throw new AggregateError(failures, 'teardown_failed')
      }
    })
    return (step: () => Promise<unknown>) => {
      steps.push(step)
    }
  }

  test('a synthetic attempt queued under saved efforts seals no selection, runs, and records no effort', async (t) => {
    const release = teardown(t)
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    release(() => fixture.dispose())
    const stateRoot = await mkdtemp(join(tmpdir(), 'agent-effort-'))
    release(() => rm(stateRoot, { recursive: true, force: true }))
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    release(() => server.close())
    await saveAgentSettings(fixture.api.pool, fixture.config, withEfforts('0'))
    const capture = await fixture.seedCapture()
    const attempt = await queueLotAttempt(
      fixture,
      capture,
      capture.packetA.id,
      'research',
      'synthetic-session/1',
    )
    assert.strictEqual((await sealedInput(fixture, attempt.inputId)).agent, null)
    const outcome = await runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
        toolUrl: server.url,
        drivers: { 'synthetic-session/1': syntheticSessionDriver },
      },
      attempt.attemptId,
      AbortSignal.timeout(30_000),
    )
    assert.notStrictEqual(outcome, 'failed')
    const row = await fixture.db.pool.query<{ sent_effort: string | null; actual_model: string }>(
      'SELECT sent_effort,actual_model FROM agent_session WHERE attempt_id=$1',
      [attempt.attemptId],
    )
    assert.deepEqual(row.rows[0], { sent_effort: null, actual_model: 'synthetic' })
    const job = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_attempt WHERE id=$1',
      [attempt.attemptId],
    )
    const history = (
      await fixture.http(`/batches/${capture.batch.id}/processing/${job.rows[0].job_id}/history`)
    ).value as SessionHistoryDto
    const read = history.session.attempts.find((item) => item.id === attempt.attemptId)
    assert.strictEqual(read?.selection, null)
    assert.strictEqual(read && 'sent_effort' in read, false)
  })
})
