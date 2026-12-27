import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  SessionInputDto,
} from '@invimport/contracts'
import {
  dispatchVersion,
  credentialResolutions,
} from '#/agents/credentials/credential-holds.repository.ts'
import { observeDefault } from '#/agents/credentials/credential-default.service.ts'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto, triggeredLeads } from '#test/support/sessions.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { receiptAttempts } from '#test/support/stage-sessions.ts'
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
import { createSessionAttempt } from '#/processing/sessions/session-attempts.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { sealed } from '#/processing/model.ts'
import { sessionProfiles } from '#/processing/sessions/session-policy.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'
import { openingText, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { captureLogs } from '#test/support/logs.ts'

useSystemClock()

describe('agent-settings', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** Claude on with subscription sign-in as the default, Codex on with an API key. */
  function bothProviders(expected_revision: string): AgentSettingsUpdateDto {
    return {
      page_save: 1,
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
      low_confidence: 'provisional',
      important_fields: ['quantity'],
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
    profileId: 'native-agent/2' | 'shared-vm-agent/1' | 'shared-vm-agent/4' = 'native-agent/2',
  ) {
    // The VM stage profile seals `/7`, and only under a configuration that runs it.
    const stageProfile = profileId === 'shared-vm-agent/4'
    const config = stageProfile ? { ...fixture.config, profileId } : fixture.config
    return transaction(fixture.api.pool, async (client) => {
      const media = await reserveProcessingMedia(client, fixture.config, capture.batch, [lotId])
      const jobId = randomUUID()
      const attempt = await createSessionAttempt(
        client,
        config,
        profileId,
        capture.batch,
        { id: jobId, subject_id: lotId, stage },
        '1',
        media.get(lotId)!,
        null,
        { settings, ...(stageProfile ? { inputVersion: 'bench-intake-input/7' as const } : {}) },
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

  test('page saves report every problem, check revision first and refuse a hold the server does not know', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const save = (input: AgentSettingsUpdateDto) =>
      saveAgentSettings(fixture.api.pool, fixture.config, input)
    const page: AgentSettingsUpdateDto = { ...bothProviders('0'), page_save: 1 }
    page.providers.codex.enabled = false
    page.default_provider = 'codex'
    page.providers.claude.default_model = ''
    await expect(save(page)).rejects.toMatchObject({
      code: 'invalid_agent_settings',
      statusCode: 422,
      problems: [
        { field: 'providers.claude.default_model', code: 'invalid_model' },
        { field: 'default_provider', code: 'provider_off' },
        { field: 'stage_selections.research', code: 'provider_off' },
      ],
    })
    const off: AgentSettingsUpdateDto = {
      ...bothProviders('0'),
      page_save: 1,
      default_provider: null,
      stage_selections: {},
    }
    off.providers.claude.enabled = false
    off.providers.codex.enabled = false
    await expect(save(off)).rejects.toMatchObject({
      code: 'invalid_agent_settings',
      problems: [{ field: 'providers', code: 'no_provider' }],
    })
    await expect(
      save({
        ...bothProviders('0'),
        credentials: { claude: { subscription: { hold_id: 'c'.repeat(32) } } },
      }),
    ).rejects.toMatchObject({
      code: 'invalid_agent_settings',
      problems: [{ field: 'credentials.claude.subscription', code: 'invalid_hold' }],
    })
    for (const table of [
      'agent_settings',
      'agent_settings_save_receipt',
      'agent_credential_in_use',
    ]) {
      assert.strictEqual((await fixture.db.pool.query('SELECT * FROM ' + table)).rows.length, 0)
    }
    const valid = { ...bothProviders('0'), page_save: 1 as const }
    assert.strictEqual((await save(valid)).revision, '1')
    assert.deepEqual(await save(valid), { save_id: valid.save_id, replayed: true, revision: '1' })
    await expect(save(page)).rejects.toMatchObject({ code: 'revision_conflict', statusCode: 412 })
  })

  test('host page saves use only key presence reported by the worker', async (t) => {
    const fixture = await processingFixture({ profileId: 'native-agent/2', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const page = { ...bothProviders('0'), page_save: 1 as const }
    const save = (codex: boolean) =>
      saveAgentSettings(fixture.api.pool, fixture.config, page, { codex })
    await expect(save(false)).rejects.toMatchObject({
      problems: [{ field: 'credentials.codex.api_key', code: 'missing_credential' }],
    })
    assert.strictEqual((await save(true)).revision, '1')
    assert.strictEqual((await save(false)).revision, '1')
  })

  test('a late default cannot undo removal or a guest reset and never overrides dispatch', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const runner = fixture.runner.pool
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const read = async () => {
      const rows = await transaction(fixture.api.pool, credentialResolutions)
      return rows.map(({ at, ...row }) => {
        assert.ok(at instanceof Date)
        return row
      })
    }
    const observe = (order: number, epoch: string, generation: number, version_id: string | null) =>
      observeDefault(runner, kind, { epoch, generation, version_id }, BigInt(order))
    await observe(1, a, 1, a)
    await observe(3, a, 2, null)
    await observe(2, a, 1, a)
    assert.deepEqual(await read(), [{ ...kind, selected: false, version_id: null }])
    await observe(5, b, 0, b)
    await observe(4, a, 3, a)
    assert.deepEqual(await read(), [{ ...kind, selected: false, version_id: b }])
    assert.strictEqual(await dispatchVersion(runner, kind), undefined)
    await fixture.db.pool.query(
      "INSERT INTO agent_credential_in_use(provider, authentication) VALUES ('claude','subscription')",
    )
    assert.strictEqual(await dispatchVersion(runner, kind), null)
    await observe(6, b, 1, a)
    assert.deepEqual(await read(), [{ ...kind, selected: true, version_id: null }])
  })

  async function credentialPageFixture(t: TestHooks) {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const holds = ['a'.repeat(32), 'b'.repeat(32)]
    for (const id of holds) {
      await fixture.db.pool.query(
        `INSERT INTO agent_credential_hold
        (version_id,provider,authentication,checked_at,expires_at,checked,state)
        VALUES ($1,'claude','subscription',now(),now()+interval '1 hour','provider','held')`,
        [id],
      )
    }
    const page = (hold_id: string): AgentSettingsUpdateDto => ({
      ...bothProviders('0'),
      page_save: 1,
      credentials: { claude: { subscription: { hold_id } } },
    })
    return { fixture, first: page(holds[0]), second: page(holds[1]) }
  }

  test('released and deleting versions cannot be adopted or produce a receipt', async (t) => {
    const { fixture, first } = await credentialPageFixture(t)
    for (const state of ['released', 'deleting', 'deleted']) {
      await fixture.db.pool.query('UPDATE agent_credential_hold SET state=$1', [state])
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, first),
      ).rejects.toMatchObject({
        problems: [{ field: 'credentials.claude.subscription', code: 'invalid_hold' }],
      })
    }
    assert.strictEqual(
      (await fixture.db.pool.query('SELECT * FROM agent_settings_save_receipt')).rowCount,
      0,
    )
  })

  test('offline removal retires the selected version and blocks re-enabling without a credential', async (t) => {
    const { fixture, first } = await credentialPageFixture(t)
    const save = (input: AgentSettingsUpdateDto) =>
      saveAgentSettings(fixture.api.pool, fixture.config, input)
    await save(first)
    const removal = bothProviders('1')
    removal.providers.claude.enabled = false
    removal.default_provider = 'codex'
    await save({
      ...removal,
      page_save: 1,
      credentials: { claude: { subscription: { remove: true } } },
    })
    assert.strictEqual(
      await dispatchVersion(fixture.runner.pool, {
        provider: 'claude',
        authentication: 'subscription',
      }),
      null,
    )
    assert.strictEqual(
      (
        await fixture.db.pool.query(
          "SELECT version_id FROM agent_credential_hold WHERE state='retired'",
        )
      ).rows[0].version_id,
      'a'.repeat(32),
    )
    await expect(save({ ...bothProviders('2'), page_save: 1 })).rejects.toMatchObject({
      problems: [{ field: 'credentials.claude.subscription', code: 'missing_credential' }],
    })
  })

  for (const outcome of ['COMMIT', 'ROLLBACK'] as const) {
    test('a lost page commit answer settles by receipt after ' + outcome, async (t) => {
      const { fixture, first } = await credentialPageFixture(t)
      const pool = fixture.api.pool
      const client = await pool.connect()
      // database.transaction sends COMMIT only after the settings, adoption and receipt writes.
      const lost = new Proxy(client, {
        get(target, key) {
          if (key === 'query')
            return async (...args: unknown[]) => {
              if (args[0] === 'COMMIT') {
                await target.query(outcome)
                throw new Error('connection_lost')
              }
              return Reflect.apply(target.query, target, args)
            }
          const value: unknown = Reflect.get(target, key)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const disconnected = new Proxy(pool, {
        get(target, key) {
          return key === 'connect' ? async () => lost : Reflect.get(target, key)
        },
      })
      await expect(saveAgentSettings(disconnected, fixture.config, first)).rejects.toThrow(
        /connection_lost/,
      )
      const expected = outcome === 'COMMIT' ? 1 : 0
      for (const table of [
        'agent_settings',
        'agent_settings_save_receipt',
        'agent_credential_in_use',
        'agent_vm_model_catalog',
      ]) {
        assert.strictEqual((await pool.query('SELECT * FROM ' + table)).rowCount, expected, table)
      }
      assert.strictEqual(
        (await pool.query("SELECT * FROM agent_credential_hold WHERE state='adopted'")).rowCount,
        expected,
      )
      const result = await saveAgentSettings(pool, fixture.config, first)
      assert.strictEqual('replayed' in result, outcome === 'COMMIT')
      assert.strictEqual(result.revision, '1')
    })
  }

  test('two settings scopes serialize competing adoptions and retire only the displaced version', async (t) => {
    const { fixture, first, second } = await credentialPageFixture(t)
    const actorId = randomUUID()
    await fixture.db.pool.query('INSERT INTO operator VALUES ($1,$2,$3)', [
      actorId,
      'development',
      'fixture-' + actorId,
    ])
    const pool = fixture.api.pool
    const other = { ...fixture.config, actorId }
    const saves = await Promise.all([
      saveAgentSettings(pool, fixture.config, first),
      saveAgentSettings(pool, other, second),
    ])
    assert.deepEqual(
      saves.map((result) => result.revision),
      ['1', '1'],
    )
    const rows =
      await pool.query(`SELECT state,u.version_id IS NOT NULL AS selected FROM agent_credential_hold h
      LEFT JOIN agent_credential_in_use u ON u.version_id=h.version_id ORDER BY state`)
    assert.deepEqual(rows.rows, [
      { state: 'adopted', selected: true },
      { state: 'retired', selected: false },
    ])
  })

  test('page transaction adopts once, retires a replaced credential and replays after deletion', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.db.pool
    const save = (input: AgentSettingsUpdateDto) =>
      saveAgentSettings(fixture.api.pool, fixture.config, input)
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const expired = 'e'.repeat(32)
    for (const version of [a, b, expired]) {
      await pool.query(
        `INSERT INTO agent_credential_hold
        (version_id,provider,authentication,checked_at,expires_at,checked,model_count,state)
        VALUES ($1,'claude','subscription',now()-interval '2 hours',
        CASE WHEN $2 THEN now()-interval '1 minute' ELSE now()+interval '1 hour' END,'provider',7,'held')`,
        [version, version === expired],
      )
    }
    const page = (rev: string, hold_id: string): AgentSettingsUpdateDto => ({
      ...bothProviders(rev),
      page_save: 1,
      credentials: { claude: { subscription: { hold_id } } },
    })
    const first = page('0', a)
    const selected = async () =>
      (await pool.query('SELECT version_id FROM agent_credential_in_use')).rows
    const state = async (id: string) =>
      (await pool.query('SELECT state FROM agent_credential_hold WHERE version_id=$1', [id]))
        .rows[0].state
    assert.strictEqual((await save(first)).revision, '1')
    assert.deepEqual(await selected(), [{ version_id: a }])
    assert.strictEqual(await state(a), 'adopted')
    await expect(save(page('1', expired))).rejects.toMatchObject({
      problems: [{ field: 'credentials.claude.subscription', code: 'expired_hold' }],
    })
    await expect(
      save({ ...page('1', b), credentials: { codex: { api_key: { hold_id: b } } } }),
    ).rejects.toMatchObject({ code: 'invalid_agent_settings' })
    await expect(
      save({ ...page('1', b), credentials: { claude: { subscription: { remove: true } } } }),
    ).rejects.toMatchObject({ code: 'invalid_agent_settings' })
    assert.deepEqual(await selected(), [{ version_id: a }])
    assert.strictEqual(await state(b), 'held')
    assert.strictEqual((await save(page('1', b))).revision, '2')
    assert.strictEqual(await state(a), 'retired')
    assert.strictEqual(await state(b), 'adopted')
    assert.deepEqual(await selected(), [{ version_id: b }])
    await pool.query("UPDATE agent_credential_hold SET state='deleted' WHERE version_id=$1", [a])
    assert.deepEqual(await save(first), { save_id: first.save_id, revision: '1', replayed: true })
    assert.deepEqual(await selected(), [{ version_id: b }])
    assert.strictEqual(
      (await pool.query('SELECT * FROM agent_settings_save_receipt')).rows.length,
      2,
    )
  })

  test('both providers, step choices and the new fields round-trip under one revision', async () => {
    const fixture = await processingFixture()
    try {
      const saved = await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const {
        page_save: _page,
        expected_revision: _,
        save_id: _saveId,
        ...fields
      } = bothProviders('0')
      assert.deepEqual(saved, { revision: '1', ...fields })
      assert.deepEqual(await readAgentSettings(fixture.api.pool, fixture.config), saved)
      // The rollback columns follow the default provider.
      assert.deepEqual(await legacyColumns(fixture), {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
      })
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0')),
      ).rejects.toMatchObject({
        message: 'revision_conflict',
      })
      const next = await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        default_provider: 'codex',
      })
      assert.strictEqual(next.revision, '2')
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
        await expect(
          saveAgentSettings(fixture.api.pool, fixture.config, input),
          name,
        ).rejects.toMatchObject({ message: 'invalid_agent_settings' })
      }
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '1')
    } finally {
      await fixture.dispose()
    }
  })

  test('lots per session read as 5 and 8 before any save, and a save of new values reads back', async () => {
    const fixture = await processingFixture()
    try {
      const before = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.deepEqual(before.lots_per_session, { research: 5, images: 8 })
      assert.strictEqual(lotsPerSession(before, 'research'), 5)
      assert.strictEqual(lotsPerSession(before, 'images'), 8)

      const first = await saveFresh(fixture, bothProviders('0'))
      assert.deepEqual(first.lots_per_session, { research: 5, images: 8 })
      const saved = await saveFresh(fixture, {
        ...bothProviders('1'),
        lots_per_session: { research: 1, images: 20 },
      })
      assert.strictEqual(saved.revision, '2')

      const after = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.deepEqual(after.lots_per_session, { research: 1, images: 20 })
      assert.strictEqual(lotsPerSession(after, 'research'), 1)
      assert.strictEqual(lotsPerSession(after, 'images'), 20)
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
        await expect(
          saveAgentSettings(fixture.api.pool, fixture.config, {
            ...bothProviders('1'),
            lots_per_session,
          }),
        ).rejects.toMatchObject({ message: 'invalid_contract' })
      }
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(current.revision, '1')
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
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, {
          ...save,
          lots_per_session: { research: 3, images: 13 },
        }),
      ).rejects.toMatchObject({ message: 'save_receipt_mismatch' })
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(current.revision, '2')
      assert.deepEqual(current.lots_per_session, { research: 3, images: 12 })
    } finally {
      await fixture.dispose()
    }
  })

  test('a style over 500 characters is refused and nothing is saved', async () => {
    const fixture = await processingFixture()
    try {
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, {
          ...bothProviders('0'),
          part_description_style: 'x'.repeat(501),
        }),
      ).rejects.toMatchObject({ message: 'invalid_contract' })
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '0')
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
        low_confidence: 'provisional',
        important_fields: ['quantity'],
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
      assert.strictEqual(turns.length, 1)
      const opening = JSON.parse(turns[0].text) as {
        part_description_style?: string
        instructions: string
      }
      const style = 'Type, key values, package, then variant'
      assert.strictEqual(opening.part_description_style, style)
      assert.match(opening.instructions, /in the pattern part_description_style gives/)
      assert.strictEqual(turns[0].instructions.includes(style), false)
      assert.strictEqual(
        createHash('sha256').update(turns[0].instructions, 'utf8').digest('hex'),
        sessionProfiles['native-agent/2'].instructionDigest,
      )
      // A resumed turn carries only its inbox count.
      const resumed = openingText(await sealedInput(fixture, attempt.inputId), 1, true)
      assert.strictEqual(resumed.includes(style), false)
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
        assert.strictEqual(theirs.providers.claude.default_model, 'opus')
        assert.strictEqual(theirs.providers.codex.enabled, false)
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
        await expect(
          saveAgentSettings(fixture.api.pool, fixture.config, input),
        ).rejects.toMatchObject({
          message: 'invalid_agent_settings',
        })
      }
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '0')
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
      assert.strictEqual(saved.revision, '2')
      assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, off)
      // A stale revision is refused and changes nothing.
      await expect(
        saveAgentSettings(
          fixture.api.pool,
          fixture.config,
          singleProvider({
            expected_revision: '1',
            selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
          }),
        ),
      ).rejects.toMatchObject({ message: 'revision_conflict' })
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

  /** Whether `text` is the bytes of the first digest followed by a blank line and the second's. */
  function sealedPair(text: string, first: string, second: string) {
    const digest = (part: string) => createHash('sha256').update(part, 'utf8').digest('hex')
    for (let at = text.indexOf('\n\n'); at !== -1; at = text.indexOf('\n\n', at + 1)) {
      if (digest(text.slice(0, at)) === first && digest(text.slice(at + 2)) === second) {
        return true
      }
    }
    return false
  }

  test('a VM web session opens with its sealed web research, outside the instructions', async (t) => {
    // A `/4` batch whose lead formed lots and whose Match searches settled, so its lots can run.
    const formed = await formedBatch(t, { stageInputs: true, profileId: 'shared-vm-agent/4' })
    const { fixture, batchId } = formed
    const turns: { text: string; instructions: string }[] = []
    const deps = {
      ...formed.deps,
      drivers: {
        'shared-vm-agent/4': async (turn: { text: string; instructions: string }) => {
          turns.push({ text: turn.text, instructions: turn.instructions })
          throw new Error('stop after the opening turn')
        },
      },
    }
    type Web = { public_pages: boolean; prefer_datasheets: boolean }
    const saveWeb = async (web: Web) => {
      const revision = (await readAgentSettings(fixture.api.pool, fixture.config)).revision
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders(revision),
        // Room to start at once beside the formed batch's other queued lot sessions.
        session_concurrency: 8,
        web,
      })
    }
    // A lot's stage started again through the Start route, then claimed, which seals its input
    // with the settings saved now and the lot's settled Match outcome.
    const startedLot = async (stage: 'research' | 'images') => {
      const lot = await formed.lot('led 0603 red')
      const started = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await formed.read()).revision,
        subject_ids: [lot.id],
        stages: [stage],
      })
      assert.strictEqual(started.status, 202, JSON.stringify(started.value))
      const [attempt] = await receiptAttempts(fixture, started.value)
      return attempt
    }
    // A new batch's Examine lead, sealed by the Examine trigger.
    const lead = async () => {
      const capture = await fixture.seedCapture()
      const [examine] = await triggeredLeads(fixture, [capture.batch.id])
      return examine.attempt
    }
    const opening = async (web: Web, stage: 'research' | 'images' | 'examine') => {
      await saveWeb(web)
      const attempt = stage === 'examine' ? await lead() : await startedLot(stage)
      // The opposite values saved while it waits for a slot never reach its opening message.
      await saveWeb({ public_pages: !web.public_pages, prefer_datasheets: !web.prefer_datasheets })
      const opened = turns.length
      const result = await runSessionTurn(deps, attempt, new AbortController().signal)
      assert.strictEqual(turns.length, opened + 1, `${stage} did not open: ${String(result)}`)
      const turn = turns.at(-1)!
      // A `/7` turn's instructions are the profile's digest-verified bytes, then its stage
      // pack's, for a lot group as for a lead (session-runner.service.ts, `runSessionTurn`).
      assert.ok(
        sealedPair(
          turn.instructions,
          sessionProfiles['shared-vm-agent/4'].instructionDigest,
          stagePacks['shared-vm-agent/4']![stage],
        ),
        stage,
      )
      assert.notMatch(turn.instructions, /Public web pages are|Prefer manufacturer datasheets/)
      return (JSON.parse(turn.text) as { instructions: string }).instructions
    }
    // Mixed pairs, so each line follows its own setting.
    const pagesOnly = await opening({ public_pages: true, prefer_datasheets: false }, 'research')
    assert.match(pagesOnly, /Public web pages are allowed/)
    assert.notMatch(pagesOnly, /Prefer manufacturer datasheets/)
    const datasheetsOnly = await opening({ public_pages: false, prefer_datasheets: true }, 'images')
    assert.match(datasheetsOnly, /Public web pages are not available/)
    assert.match(datasheetsOnly, /rely on search results and the staged evidence/)
    assert.match(datasheetsOnly, /Prefer manufacturer datasheets over distributor pages/)
    // The batch's lead opens with its own sealed web research as well.
    const leadOpening = await opening({ public_pages: true, prefer_datasheets: false }, 'examine')
    assert.match(leadOpening, /Public web pages are allowed/)
    assert.notMatch(leadOpening, /Prefer manufacturer datasheets/)
    assert.strictEqual(turns.length, 3)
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
      assert.notMatch(text, /Public web pages|manufacturer datasheets/)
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
          'shared-vm-agent/4',
        )
        assert.deepEqual((await sealedInput(fixture, attempt.inputId)).web, web)
      }
    } finally {
      await fixture.dispose()
    }
  })
})
