import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import type { AgentSettingsUpdateDto } from '@invimport/contracts'
import {
  dispatchVersion,
  credentialResolutions,
} from '#/agents/credentials/credential-holds.repository.ts'
import { observeDefault } from '#/agents/credentials/credential-default.service.ts'
import { processingFixture } from '#test/support/processing.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { transaction } from '#/db/database.ts'
import { bothProviders } from '#test/support/agent-settings-batch.ts'

useSystemClock()

describe('adopting credentials in a settings save', () => {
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
})
