import { useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  SessionInputDto,
} from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import {
  lotsPerSession,
  readAgentSettings,
  saveAgentSettings,
  unsavedAgentSettings,
} from '#/agents/settings.service.ts'
import { transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { reserveProcessingMedia } from '#/processing/media.service.ts'
import { createSessionAttempt } from '#/processing/session-attempts.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { startProcessing } from '#/processing/jobs.service.ts'
import { sealed } from '#/processing/model.ts'
import { nativeProfileId } from '#/agents/policy.ts'
import { sessionProfiles } from '#/processing/session-policy.ts'
import { openingText, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { discardLog, recordingLog } from '#/events/log.ts'
import { describe } from 'node:test'

useSystemClock()

describe('agent-settings', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** Claude on with subscription sign-in as the default, Codex on with an API key. */
  function bothProviders(expected_revision: string): AgentSettingsUpdateDto {
    return {
      expected_revision,
      save_id: randomUUID(),
      providers: {
        claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
        codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-6.1-sol' },
      },
      default_provider: 'claude',
      stage_selections: { research: { provider: 'codex', model: 'gpt-6-luna' } },
      stage_instructions: {},
      session_concurrency: 2,
      lots_per_session: { research: 5, images: 8 },
      new_batch_instructions: 'Count reels by their labels.',
      part_description_style: 'Type, key values, package, then variant',
      auto_tags_default: true,
      web: { public_pages: false, prefer_datasheets: true },
    }
  }

  /** A save sent once answers with the settings, never a resend's receipt. */
  async function saveFresh(fixture: Fixture, input: AgentSettingsUpdateDto) {
    const result = await saveAgentSettings(fixture.api.pool, fixture.config, input)
    assert.ok(!('replayed' in result))
    return result
  }

  const legacyColumns = async (fixture: Fixture) =>
    (
      await fixture.db.pool.query<{ provider: string; authentication: string; model: string }>(
        'SELECT provider,authentication,model FROM agent_settings',
      )
    ).rows[0]

  /** Queues one session attempt for a lot at a stage, the way Processing does. */
  async function queueLotAttempt(
    fixture: Fixture,
    capture: Awaited<ReturnType<Fixture['seedCapture']>>,
    lotId: string,
    stage: 'research' | 'images',
    settings?: AgentSettingsDto,
    profileId: 'native-agent/2' | 'shared-vm-agent/1' | 'shared-vm-agent/3' = 'native-agent/2',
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
        { settings },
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

  test('both providers, step choices and the new fields round-trip under one revision', async () => {
    const fixture = await processingFixture()
    try {
      const saved = await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const { expected_revision: _, save_id: _saveId, ...fields } = bothProviders('0')
      assert.deepEqual(saved, { revision: '1', ...fields })
      assert.deepEqual(await readAgentSettings(fixture.api.pool, fixture.config), saved)
      // The rollback columns follow the default provider.
      assert.deepEqual(await legacyColumns(fixture), {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
      })
      await assert.rejects(
        saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0')),
        {
          message: 'revision_conflict',
        },
      )
      const next = await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        default_provider: 'codex',
      })
      assert.equal(next.revision, '2')
      assert.deepEqual(await legacyColumns(fixture), {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6.1-sol',
      })
    } finally {
      await fixture.dispose()
    }
  })

  test('settings that could seal an unusable selection are refused and change nothing', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const base = bothProviders('1')
      const off = { ...base.providers.codex, enabled: false }
      const cases: [string, AgentSettingsUpdateDto][] = [
        ['a provider on with no default', { ...base, default_provider: null }],
        [
          'the default provider off',
          {
            ...base,
            providers: { ...base.providers, codex: off },
            default_provider: 'codex',
            stage_selections: {},
          },
        ],
        [
          'no provider on but a default set',
          {
            ...base,
            providers: { claude: { ...base.providers.claude, enabled: false }, codex: off },
            stage_selections: {},
          },
        ],
        [
          'a step on a provider that is off',
          { ...base, providers: { ...base.providers, codex: off } },
        ],
        [
          'a provider on with an invalid model',
          {
            ...base,
            providers: {
              ...base.providers,
              claude: { ...base.providers.claude, default_model: 'not a model' },
            },
          },
        ],
        [
          'a step with an invalid model',
          { ...base, stage_selections: { images: { provider: 'claude', model: '' } } },
        ],
      ]
      for (const [name, input] of cases) {
        await assert.rejects(
          saveAgentSettings(fixture.api.pool, fixture.config, input),
          { message: 'invalid_agent_settings' },
          name,
        )
      }
      assert.equal((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '1')
    } finally {
      await fixture.dispose()
    }
  })

  test('a first save with no provider on keeps other settings and valid rollback columns', async () => {
    const fixture = await processingFixture()
    try {
      const { revision, ...fields } = unsavedAgentSettings()
      const saved = await saveFresh(fixture, {
        ...fields,
        expected_revision: revision,
        save_id: randomUUID(),
        new_batch_instructions: 'Count reels by their labels.',
      })
      assert.equal(saved.revision, '1')
      assert.equal(saved.default_provider, null)
      assert.equal(saved.new_batch_instructions, 'Count reels by their labels.')
      assert.deepEqual(await legacyColumns(fixture), {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
      })
    } finally {
      await fixture.dispose()
    }
  })

  test('lots per session read as 5 and 8 before any save, and a save of new values reads back', async () => {
    const fixture = await processingFixture()
    try {
      const before = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.deepEqual(before.lots_per_session, { research: 5, images: 8 })
      assert.equal(lotsPerSession(before, 'research'), 5)
      assert.equal(lotsPerSession(before, 'images'), 8)

      const first = await saveFresh(fixture, bothProviders('0'))
      assert.deepEqual(first.lots_per_session, { research: 5, images: 8 })
      const saved = await saveFresh(fixture, {
        ...bothProviders('1'),
        lots_per_session: { research: 1, images: 20 },
      })
      assert.equal(saved.revision, '2')

      const after = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.deepEqual(after.lots_per_session, { research: 1, images: 20 })
      assert.equal(lotsPerSession(after, 'research'), 1)
      assert.equal(lotsPerSession(after, 'images'), 20)
    } finally {
      await fixture.dispose()
    }
  })

  test('lots per session outside 1 to 20 are refused and nothing is saved', async () => {
    const fixture = await processingFixture()
    try {
      await saveFresh(fixture, bothProviders('0'))
      for (const lots_per_session of [
        { research: 0, images: 8 },
        { research: 5, images: 21 },
      ]) {
        await assert.rejects(
          saveAgentSettings(fixture.api.pool, fixture.config, {
            ...bothProviders('1'),
            lots_per_session,
          }),
          { message: 'invalid_contract' },
        )
      }
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.equal(current.revision, '1')
      assert.deepEqual(current.lots_per_session, { research: 5, images: 8 })
    } finally {
      await fixture.dispose()
    }
  })

  test('a resend of a lots per session save replays its receipt, and other lots are a mismatch', async () => {
    const fixture = await processingFixture()
    try {
      await saveFresh(fixture, bothProviders('0'))
      const save = { ...bothProviders('1'), lots_per_session: { research: 3, images: 12 } }
      await saveFresh(fixture, save)

      const resend = await saveAgentSettings(fixture.api.pool, fixture.config, save)
      assert.deepEqual(resend, { save_id: save.save_id, revision: '2', replayed: true })
      // The digest covers the lots, so the same save ID with other lots is refused.
      await assert.rejects(
        saveAgentSettings(fixture.api.pool, fixture.config, {
          ...save,
          lots_per_session: { research: 3, images: 13 },
        }),
        { message: 'save_receipt_mismatch' },
      )
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.equal(current.revision, '2')
      assert.deepEqual(current.lots_per_session, { research: 3, images: 12 })
    } finally {
      await fixture.dispose()
    }
  })

  test('a style over 500 characters is refused and nothing is saved', async () => {
    const fixture = await processingFixture()
    try {
      await assert.rejects(
        saveAgentSettings(fixture.api.pool, fixture.config, {
          ...bothProviders('0'),
          part_description_style: 'x'.repeat(501),
        }),
        { message: 'invalid_contract' },
      )
      assert.equal((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '0')
    } finally {
      await fixture.dispose()
    }
  })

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
      assert.equal(researchInput.settings_revision, '1')
      assert.equal(imagesInput.settings_revision, '1')
      assert.equal(researchInput.part_description_style, 'Type, key values, package, then variant')
      assert.equal(imagesInput.part_description_style, 'Type, key values, package, then variant')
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
      assert.equal('part_description_style' in (await sealedInput(fixture, attempt.inputId)), false)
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
        log: discardLog(systemClock),
        quietMs: 0,
      })
      const lead = await fixture.db.pool.query<{ input_id: string }>(
        `SELECT a.input_id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
       WHERE j.batch_id=$1 AND j.stage='examine'`,
        [capture.batch.id],
      )
      assert.equal(lead.rows.length, 1)
      assert.deepEqual((await sealedInput(fixture, lead.rows[0].input_id)).agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-astra',
      })
    } finally {
      await fixture.dispose()
    }
  })

  test('a retried Examine batch waiting for a provider is not recovered until its lead starts', async () => {
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    try {
      const capture = await fixture.seedCapture()
      await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 })
      const log = recordingLog({ clock: systemClock })
      // An earlier sweep's failure left the batch to retry.
      const retrying = new Set([capture.batch.id])
      const sweep = () =>
        triggerExamine(fixture.writer.pool, fixture.config, { log, quietMs: 0, retrying })

      assert.deepEqual((await sweep()).created, [])
      assert.equal(log.records.length, 0)
      assert.deepEqual([...retrying], [capture.batch.id])

      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        stage_selections: { examine: { provider: 'codex', model: 'gpt-6-astra' } },
      })
      assert.equal((await sweep()).created.length, 1)
      assert.deepEqual(
        log.records.map((record) => [record.event, record.batch_id]),
        [['examine_trigger_recovered', capture.batch.id]],
      )
    } finally {
      await fixture.dispose()
    }
  })

  const SETTINGS_MIGRATION = '0032_settings_debug_mode.sql'

  async function migrateBeforeSettings(pool: import('pg').Pool) {
    const directory = new URL('../../migrations/', import.meta.url)
    await pool.query(
      'CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, sha256 text NOT NULL)',
    )
    const names = (await readdir(directory))
      .filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name) && name < SETTINGS_MIGRATION)
      .sort()
    for (const name of names) {
      const sql = await readFile(new URL(name, directory), 'utf8')
      await pool.query(sql)
      await pool.query('INSERT INTO schema_migration VALUES ($1,$2)', [
        name,
        createHash('sha256').update(sql).digest('hex'),
      ])
    }
  }

  test('migration 0032 carries an existing selection over to its provider, on', async () => {
    const db = await isolatedDatabase({ migrate: false })
    try {
      await migrateBeforeSettings(db.pool)
      const identity = await seedAuthority(db.pool)
      const binding = {
        actorId: identity.actor,
        targetId: identity.target,
        targetContextId: identity.context,
      }
      // A model outside the suggestion lists carries over unchanged.
      await db.pool.query(
        `INSERT INTO agent_settings(actor_id,target_id,target_context_id,revision,provider,authentication,model,session_concurrency)
       VALUES($1,$2,$3,7,'codex','api_key','gpt-test-one',2)`,
        [identity.actor, identity.target, identity.context],
      )
      await migrate(db.pool)
      assert.deepEqual(await readAgentSettings(db.pool, binding), {
        revision: '7',
        providers: {
          claude: { enabled: false, authentication: 'subscription', default_model: 'sonnet' },
          codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-test-one' },
        },
        default_provider: 'codex',
        stage_selections: {},
        // Added by 0045: a row saved before it has no step instructions.
        stage_instructions: {},
        session_concurrency: 2,
        // Added by 0062: a row saved before it reads the column defaults.
        lots_per_session: { research: 5, images: 8 },
        new_batch_instructions: '',
        part_description_style: '',
        auto_tags_default: false,
        // Added by 0034: a row saved before it reads web research as on.
        web: { public_pages: true, prefer_datasheets: true },
      })
    } finally {
      await db.dispose()
    }
  })

  test('the style sealed at queue time reaches the opening turn only, outside the instructions', async () => {
    const fixture = await processingFixture()
    const root = await mkdtemp(join(tmpdir(), 'description-style-'))
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const capture = await fixture.seedCapture()
      // Images runs on the default provider, Claude.
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'images')
      // Saved while the attempt waits for a slot: it keeps the style it was queued with.
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        part_description_style: 'Something else entirely',
      })
      const turns: { text: string; instructions: string }[] = []
      const deps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          'native-agent/2': async (turn: { text: string; instructions: string }) => {
            turns.push({ text: turn.text, instructions: turn.instructions })
            throw new Error('stop after the opening turn')
          },
        },
      }
      await runSessionTurn(deps, attempt.attemptId, new AbortController().signal)
      assert.equal(turns.length, 1)
      const opening = JSON.parse(turns[0].text) as {
        part_description_style?: string
        instructions: string
      }
      const style = 'Type, key values, package, then variant'
      assert.equal(opening.part_description_style, style)
      assert.match(opening.instructions, /in the pattern part_description_style gives/)
      assert.equal(turns[0].instructions.includes(style), false)
      assert.equal(
        createHash('sha256').update(turns[0].instructions, 'utf8').digest('hex'),
        sessionProfiles['native-agent/2'].instructionDigest,
      )
      // A resumed turn carries only its inbox count.
      const resumed = openingText(await sealedInput(fixture, attempt.inputId), 1, true)
      assert.equal(resumed.includes(style), false)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('each actor reads only its own provider rows', async () => {
    const fixture = await processingFixture()
    try {
      const other = randomUUID()
      await fixture.db.pool.query('INSERT INTO operator VALUES ($1,$2,$3)', [
        other,
        'development',
        `fixture-${other}`,
      ])
      const otherScope = { ...fixture.config, actorId: other }
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      await saveAgentSettings(fixture.api.pool, otherScope, {
        ...bothProviders('0'),
        providers: {
          claude: { enabled: true, authentication: 'api_key', default_model: 'opus' },
          codex: { enabled: false, authentication: 'subscription', default_model: 'gpt-6-astra' },
        },
        stage_selections: {},
      })
      for (const lock of [false, true]) {
        const mine = await readAgentSettings(fixture.api.pool, fixture.config, lock)
        assert.deepEqual(mine.providers, bothProviders('0').providers, `lock ${lock}`)
        const theirs = await readAgentSettings(fixture.api.pool, otherScope, lock)
        assert.equal(theirs.providers.claude.default_model, 'opus')
        assert.equal(theirs.providers.codex.enabled, false)
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('an attempt given a settings read seals that read, not a later save', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const read = await readAgentSettings(fixture.api.pool, fixture.config)
      // Saved after the read: both providers off, no style.
      const { revision, ...off } = unsavedAgentSettings()
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...off,
        expected_revision: '1',
        save_id: randomUUID(),
      })
      const capture = await fixture.seedCapture()
      const attempt = await queueLotAttempt(fixture, capture, capture.packetA.id, 'research', read)
      const input = await sealedInput(fixture, attempt.inputId)
      assert.equal(revision, '0')
      assert.equal(input.settings_revision, '1')
      assert.deepEqual(input.agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
      })
      assert.equal(input.part_description_style, 'Type, key values, package, then variant')
    } finally {
      await fixture.dispose()
    }
  })

  test("native-agent/1 seals each stage's own provider too", async () => {
    const fixture = await processingFixture({ profileId: nativeProfileId })
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const capture = await fixture.seedCapture()
      const queued = (await startProcessing(
        fixture.api.pool,
        fixture.config,
        capture.batch.id,
        randomUUID(),
        {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: capture.batch.revision,
          subject_ids: [capture.packetA.id],
          stages: ['reading', 'research'],
        },
      )) as { attempt_ids: string[] }
      const rows = await fixture.db.pool.query<{ stage: string; manifest_bytes: Buffer }>(
        `SELECT j.stage, i.manifest_bytes FROM processing_attempt a
       JOIN processing_job j ON j.id=a.job_id JOIN processing_input i ON i.id=a.input_id
       WHERE a.id = ANY($1::uuid[])`,
        [queued.attempt_ids],
      )
      const sealed = Object.fromEntries(
        rows.rows.map((row) => [row.stage, JSON.parse(row.manifest_bytes.toString('utf8'))]),
      )
      assert.deepEqual(sealed.reading.agent, {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
      })
      assert.deepEqual(sealed.research.agent, {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6-luna',
      })
      assert.equal(sealed.reading.settings_revision, '1')
      assert.equal(sealed.research.settings_revision, '1')
    } finally {
      await fixture.dispose()
    }
  })

  test('an over-long model or text with a NUL is an invalid settings error', async () => {
    const fixture = await processingFixture()
    try {
      const long = 'm'.repeat(129)
      const base = bothProviders('0')
      for (const input of [
        {
          ...base,
          stage_selections: { images: { provider: 'claude' as const, model: 'm'.repeat(2000) } },
        },
        { ...base, part_description_style: 'Type\u0000value' },
        { ...base, new_batch_instructions: 'Count\u0000reels' },
        { ...base, new_batch_instructions: 'Count \ud800 reels' },
        {
          ...base,
          providers: {
            ...base.providers,
            claude: { ...base.providers.claude, default_model: long },
          },
        },
        { ...base, stage_selections: { images: { provider: 'claude' as const, model: long } } },
      ]) {
        await assert.rejects(saveAgentSettings(fixture.api.pool, fixture.config, input), {
          message: 'invalid_agent_settings',
        })
      }
      assert.equal((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '0')
    } finally {
      await fixture.dispose()
    }
  })

  test('web research reads as on before any save, and a save keeps its values', async () => {
    const fixture = await processingFixture()
    try {
      assert.deepEqual(unsavedAgentSettings().web, { public_pages: true, prefer_datasheets: true })
      assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, {
        public_pages: true,
        prefer_datasheets: true,
      })
      const first = await saveFresh(
        fixture,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
        }),
      )
      // Saving other settings leaves web research on.
      assert.deepEqual(first.web, { public_pages: true, prefer_datasheets: true })
      const off = { public_pages: false, prefer_datasheets: false }
      const saved = await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '1',
          selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
          web: off,
        }),
      )
      assert.equal(saved.revision, '2')
      assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, off)
      // A stale revision is refused and changes nothing.
      await assert.rejects(
        saveAgentSettings(
          fixture.api.pool,
          fixture.config,
          singleProvider({
            expected_revision: '1',
            selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
          }),
        ),
        { message: 'revision_conflict' },
      )
      assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, off)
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
        'shared-vm-agent/3',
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
      assert.equal(sealedWeb.settings_revision, '1')
      // An input retained before web research existed still decodes, with no web settings.
      const { web: _web, ...earlier } = sealedWeb
      const retained = sealed(earlier)
      assert.equal('web' in decodeSessionInput(retained.bytes, retained.digest), false)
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
        'shared-vm-agent/3',
      )
      assert.deepEqual((await sealedInput(fixture, later.inputId)).web, {
        public_pages: false,
        prefer_datasheets: false,
      })
    } finally {
      await fixture.dispose()
    }
  })

  test('a VM web session opens with its sealed web research, outside the instructions', async () => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    const root = await mkdtemp(join(tmpdir(), 'web-research-'))
    try {
      const capture = await fixture.seedCapture()
      const turns: { text: string; instructions: string }[] = []
      const deps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          'shared-vm-agent/3': async (turn: { text: string; instructions: string }) => {
            turns.push({ text: turn.text, instructions: turn.instructions })
            throw new Error('stop after the opening turn')
          },
        },
      }
      const opening = async (
        web: { public_pages: boolean; prefer_datasheets: boolean },
        stage: 'research' | 'images',
      ) => {
        const revision = (await readAgentSettings(fixture.api.pool, fixture.config)).revision
        await saveAgentSettings(fixture.api.pool, fixture.config, {
          ...bothProviders(revision),
          web,
        })
        const attempt = await queueLotAttempt(
          fixture,
          capture,
          capture.packetA.id,
          stage,
          undefined,
          'shared-vm-agent/3',
        )
        // The opposite values saved while it waits for a slot never reach its opening message.
        await saveAgentSettings(fixture.api.pool, fixture.config, {
          ...bothProviders((BigInt(revision) + 1n).toString()),
          web: { public_pages: !web.public_pages, prefer_datasheets: !web.prefer_datasheets },
        })
        await runSessionTurn(deps, attempt.attemptId, new AbortController().signal)
        const turn = turns.at(-1)!
        // The instructions the driver receives are the profile's digest-verified bytes.
        assert.equal(
          createHash('sha256').update(turn.instructions, 'utf8').digest('hex'),
          sessionProfiles['shared-vm-agent/3'].instructionDigest,
        )
        assert.doesNotMatch(
          turn.instructions,
          /Public web pages are|Prefer manufacturer datasheets/,
        )
        return (JSON.parse(turn.text) as { instructions: string }).instructions
      }
      // Mixed pairs, so each line follows its own setting.
      const pagesOnly = await opening({ public_pages: true, prefer_datasheets: false }, 'research')
      assert.match(pagesOnly, /Public web pages are allowed/)
      assert.doesNotMatch(pagesOnly, /Prefer manufacturer datasheets/)
      const datasheetsOnly = await opening(
        { public_pages: false, prefer_datasheets: true },
        'images',
      )
      assert.match(datasheetsOnly, /Public web pages are not available/)
      assert.match(datasheetsOnly, /rely on search results and the staged evidence/)
      assert.match(datasheetsOnly, /Prefer manufacturer datasheets over distributor pages/)
      assert.equal(turns.length, 2)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a session without VM tools opens with no web research lines', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('0'),
        web: { public_pages: true, prefer_datasheets: true },
      })
      const capture = await fixture.seedCapture()
      const host = await queueLotAttempt(fixture, capture, capture.packetB.id, 'research')
      const text = openingText(await sealedInput(fixture, host.inputId), 0, false)
      assert.doesNotMatch(text, /Public web pages|manufacturer datasheets/)
    } finally {
      await fixture.dispose()
    }
  })

  test('each mixed web research pair saves, reads back and seals as saved', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const pairs = [
        { public_pages: false, prefer_datasheets: true },
        { public_pages: true, prefer_datasheets: false },
      ]
      const lots = [capture.packetA.id, capture.packetB.id]
      for (const [index, web] of pairs.entries()) {
        const revision = (await readAgentSettings(fixture.api.pool, fixture.config)).revision
        await saveAgentSettings(fixture.api.pool, fixture.config, {
          ...bothProviders(revision),
          web,
        })
        assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, web)
        const attempt = await queueLotAttempt(
          fixture,
          capture,
          lots[index],
          'research',
          undefined,
          'shared-vm-agent/3',
        )
        assert.deepEqual((await sealedInput(fixture, attempt.inputId)).web, web)
      }
    } finally {
      await fixture.dispose()
    }
  })
})
