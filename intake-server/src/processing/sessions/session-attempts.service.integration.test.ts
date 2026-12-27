import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import {
  readAgentSettings,
  saveAgentSettings,
  unsavedAgentSettings,
} from '#/agents/settings.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { sealed } from '#/processing/model.ts'
import { captureLogs } from '#test/support/logs.ts'
import { bothProviders, queueLotAttempt, sealedInput } from '#test/support/agent-settings-batch.ts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionHistoryDto, SessionInputDto } from '@invimport/contracts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { runSessionTurn, syntheticSessionDriver } from '#/agents/session/session-runner.service.ts'
import { transaction } from '#/db/database.ts'
import { reserveProcessingMedia } from '#/processing/media.service.ts'
import { createSessionAttempt } from '#/processing/sessions/session-attempts.service.ts'
import { withEfforts, withoutEfforts } from '#test/support/agent-effort.ts'

useSystemClock()

describe('what a queued attempt seals', () => {
  test('each step seals its own provider, sign-in and model, and the style, at queue time', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const capture = await fixture.seedCapture()
      const research = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
      const images = await queueLotAttempt(fixture, capture, capture.packetB.id, 'images')
      // A save while both wait for a slot changes neither.
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        part_description_style: 'Something else entirely',
      })
      const researchInput = await sealedInput(fixture, research.inputId)
      const imagesInput = await sealedInput(fixture, images.inputId)
      assert.deepEqual(researchInput.agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
      })
      assert.deepEqual(imagesInput.agent, {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
      })
      assert.strictEqual(researchInput.settings_revision, '1')
      assert.strictEqual(imagesInput.settings_revision, '1')
      assert.strictEqual(
        researchInput.part_description_style,
        'Type, key values, package, then variant',
      )
      assert.strictEqual(
        imagesInput.part_description_style,
        'Type, key values, package, then variant',
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('with no style saved, the sealed input carries none', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
        }),
      )
      const capture = await fixture.seedCapture()
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research')
      assert.strictEqual(
        'part_description_style' in (await sealedInput(fixture, attempt.inputId)),
        false,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('the Examine lead session uses the examine step choice', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        stage_selections: { examine: { provider: 'codex', model: 'gpt-6-astra' } },
      })
      const capture = await fixture.seedCapture()
      await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 })
      await triggerExamine(fixture.writer.pool, fixture.config, {
        quietMs: 0,
      })
      const lead = await fixture.db.pool.query<{ input_id: string }>(
        `SELECT a.input_id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
       WHERE j.batch_id=$1 AND j.stage='examine'`,
        [capture.batch.id],
      )
      assert.strictEqual(lead.rows.length, 1)
      assert.deepEqual((await sealedInput(fixture, lead.rows[0].input_id)).agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-astra',
      })
    } finally {
      await fixture.dispose()
    }
  })

  test('a retried Examine batch waiting for a provider is not recovered until its lead starts', async (t) => {
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    try {
      const capture = await fixture.seedCapture()
      await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 })
      const log = captureLogs(t)
      // An earlier sweep's failure left the batch to retry.
      const retrying = new Set([capture.batch.id])
      const sweep = () =>
        triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0, retrying })

      assert.deepEqual((await sweep()).created, [])
      assert.strictEqual(log.records.length, 0)
      assert.deepEqual([...retrying], [capture.batch.id])

      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        stage_selections: { examine: { provider: 'codex', model: 'gpt-6-astra' } },
      })
      assert.strictEqual((await sweep()).created.length, 1)
      assert.deepEqual(
        log.records.map((record) => [record.event, record.batch_id]),
        [['examine_trigger_recovered', capture.batch.id]],
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('an attempt given a settings read seals that read, not a later save', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const read = await readAgentSettings(fixture.api.pool, fixture.config)
      // Saved after the read: Research back on the default provider, no style.
      const { revision } = unsavedAgentSettings()
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        stage_selections: {},
        part_description_style: '',
      })
      const capture = await fixture.seedCapture()
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research', read)
      const input = await sealedInput(fixture, attempt.inputId)
      assert.strictEqual(revision, '0')
      assert.strictEqual(input.settings_revision, '1')
      assert.deepEqual(input.agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
      })
      assert.strictEqual(input.part_description_style, 'Type, key values, package, then variant')
    } finally {
      await fixture.dispose()
    }
  })

  test('a VM web attempt seals the saved web research at queue time; other profiles seal it off', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        web: { public_pages: true, prefer_datasheets: true },
      })
      const capture = await fixture.seedCapture()
      const web = await queueLotAttempt(
        fixture,
        capture,
        capture.packetA.id,
        'research',
        undefined,
        'shared-vm-agent/4',
      )
      const host = await queueLotAttempt(fixture, capture, capture.packetB.id, 'research')
      // The other VM profile has no web access, so it seals both off too.
      const vmTools = await queueLotAttempt(
        fixture,
        capture,
        capture.packetB.id,
        'images',
        undefined,
        'shared-vm-agent/1',
      )
      // Turned off while the attempt waits for a slot: it keeps what it was queued with.
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        web: { public_pages: false, prefer_datasheets: false },
      })
      const sealedWeb = await sealedInput(fixture, web.inputId)
      assert.deepEqual(sealedWeb.web, { public_pages: true, prefer_datasheets: true })
      assert.strictEqual(sealedWeb.settings_revision, '1')
      // An input without its web settings is refused; none reads as both off.
      const { web: _web, ...withoutWeb } = sealedWeb
      const unsealed = sealed(withoutWeb)
      assert.throws(() => decodeSessionInput(unsealed.bytes, unsealed.digest), /^invalid_contract$/)
      assert.deepEqual((await sealedInput(fixture, host.inputId)).web, {
        public_pages: false,
        prefer_datasheets: false,
      })
      assert.deepEqual((await sealedInput(fixture, vmTools.inputId)).web, {
        public_pages: false,
        prefer_datasheets: false,
      })
      // Queued after the save, it runs without public pages.
      const later = await queueLotAttempt(
        fixture,
        capture,
        capture.packetA.id,
        'images',
        undefined,
        'shared-vm-agent/4',
      )
      assert.deepEqual((await sealedInput(fixture, later.inputId)).web, {
        public_pages: false,
        prefer_datasheets: false,
      })
    } finally {
      await fixture.dispose()
    }
  })

  describe('the effort an attempt seals', () => {
    type Fixture = Awaited<ReturnType<typeof processingFixture>>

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
})
