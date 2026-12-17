import { captureLogs } from '#test/support/logs.ts'
import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  BUILT_IN_MODEL_CATALOG,
  READ_LEVEL_HEADER,
  type AgentCatalogModelDto,
} from '@invimport/contracts'
import { clientLevel } from '#test/support/client-level.ts'
import { ownedResources, settlesWithin } from '@invimport/test-kit/owned'
import { processingFixture } from '#test/support/processing.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { readModelCatalog, refreshModelCatalog } from '#/agents/model-catalog/api.service.ts'
import { CatalogReadError } from '#/agents/model-catalog/normalise.ts'
import {
  apiKeyGeneration,
  guestReader,
  hostClaudeApiReader,
  hostClaudeSubscriptionReader,
  hostCodexApiReader,
  type CatalogReader,
  type CatalogRead,
  type GuestCatalog,
} from '#/agents/model-catalog/readers.ts'
import type { BridgeCatalogAnswer } from '#/agents/shared-vm/coordinator.ts'
import {
  modelCatalogWorker,
  type CatalogProviderSetting,
} from '#/agents/model-catalog/worker.service.ts'
import {
  CATALOG_MAX_AGE_MS,
  CATALOG_RETRY_MS,
  observeCatalogGeneration,
  readCatalogRows,
} from '#/agents/model-catalog/model-catalog.service.ts'
import { nativeAgentHost } from '#/agents/environment.ts'

useSystemClock()

describe('model-catalog', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const fakeCli = resolve(import.meta.dirname, '../../../tests/fixtures/model-catalog-cli.cjs')

  const opus: AgentCatalogModelDto = {
    id: 'claude-opus-5-5',
    name: 'Opus 5.5',
    older: false,
    default: true,
    efforts: ['low', 'high'],
    default_effort: null,
    usable: null,
  }
  const sonnet: AgentCatalogModelDto = {
    ...opus,
    id: 'claude-sonnet-5-5',
    name: 'Sonnet 5.5',
    default: false,
  }

  /** Installs a clock the test moves by hand, for the rest of the test. */
  function clock(t: TestHooks, start = '2026-11-25T22:12:00.000Z') {
    let time = new Date(start).getTime()
    let monotonic = 0
    useClock(t, {
      ...systemClock,
      wallNow: () => new Date(time),
      epochMs: () => time,
      now: () => monotonic,
    })
    return {
      now: () => new Date(time),
      advance(ms: number) {
        time += ms
        monotonic += ms
      },
      stepWall(ms: number) {
        time += ms
      },
    }
  }

  /**
   * A guest-like fenced reader: `generation` is the sign-in now, `answers` the reads to give in
   * order (a model list under a generation, a failure, or a promise the test settles).
   */
  function fakeReader(start: string, readIn: CatalogReader['readIn'] = 'vm') {
    const state = {
      generation: start,
      reads: 0,
      generationReads: 0,
      answers: [] as (CatalogRead | CatalogReadError | Promise<CatalogRead>)[],
      /** Answers for the next generation checks, before falling back to `generation`. */
      generations: [] as (string | CatalogReadError)[],
    }
    const reader: CatalogReader = {
      readIn,
      source: 'cli',
      fenced: true,
      async read(signal) {
        state.reads++
        const answer = state.answers.shift() ?? {
          generation: state.generation,
          cliVersion: '2.1.319',
          models: [opus],
        }
        if (answer instanceof CatalogReadError) {
          throw answer
        }
        // A held answer ends with the worker's abort, as a real read does.
        return Promise.race([answer, aborted(signal)])
      },
      async generation() {
        state.generationReads++
        const queued = state.generations.shift()
        if (queued instanceof CatalogReadError) {
          throw queued
        }
        return queued ?? state.generation
      },
    }
    return { state, reader }
  }

  function aborted(signal: AbortSignal) {
    return new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
    })
  }

  /** How long a closed worker gets to finish its reads before teardown keeps the fixture. */
  const JOIN_MS = 10_000

  /** Closes a worker and confirms its reads ended, so its fixture is never dropped under one. */
  async function closed(catalog: ReturnType<typeof worker>) {
    await catalog.close()
    if (!(await settlesWithin(catalog.idle(), JOIN_MS))) {
      throw new Error('catalog_read_not_joined')
    }
  }

  async function claudeOnly(
    fixture: Fixture,
    authentication: 'subscription' | 'api_key' = 'subscription',
  ) {
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: '0',
        selection: { provider: 'claude', authentication, model: 'claude-opus-5-5' },
      }),
    )
  }

  function worker(
    fixture: Fixture,
    reader: (key: { provider: string; authentication: string }) => CatalogReader | undefined,
    providers?: CatalogProviderSetting[],
  ) {
    return modelCatalogWorker({
      pool: fixture.runner.pool,
      scope: fixture.config,
      reader,
      providers: async () =>
        providers ?? [
          { provider: 'claude', authentication: 'subscription', enabled: true },
          { provider: 'codex', authentication: 'subscription', enabled: false },
        ],
    })
  }

  /** Waits until the fake reader has been asked for its `count`th read. */
  async function readStarted(state: { reads: number }, count: number) {
    for (let i = 0; i < 250 && state.reads < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.strictEqual(state.reads, count)
  }

  async function round(catalog: ReturnType<typeof modelCatalogWorker>) {
    await catalog.pass()
    await catalog.idle()
  }

  async function claudeRow(fixture: Fixture, authentication = 'subscription') {
    const rows = await readCatalogRows(fixture.db.pool, fixture.config)
    return rows.find((row) => row.provider === 'claude' && row.authentication === authentication)
  }

  test('a good read is stored with its time, CLI version and sign-in generation', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    const catalog = worker(fixture, (key) => (key.provider === 'claude' ? reader : undefined))
    own(() => closed(catalog))

    // Before any read, the API answers the built-in list.
    const before = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(before.claude.state, 'never_read')
    assert.strictEqual(before.claude.builtin, true)
    assert.deepEqual(before.claude.models, [...BUILT_IN_MODEL_CATALOG.claude])

    await round(catalog)
    assert.strictEqual(state.reads, 1)
    const row = await claudeRow(fixture)
    assert.deepEqual(row?.models, [opus])
    assert.strictEqual(row?.cliVersion, '2.1.319')
    assert.strictEqual(row?.signInGeneration, 'rev-a')
    assert.strictEqual(row?.readAt?.toISOString(), '2026-11-25T22:12:00.000Z')
    const answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.deepEqual(answer.claude, {
      state: 'current',
      read_underway: false,
      authentication: 'subscription',
      source: 'cli',
      read_in: 'vm',
      cli_version: '2.1.319',
      read_at: '2026-11-25T22:12:00.000Z',
      attempted_at: '2026-11-25T22:12:00.000Z',
      failure: null,
      builtin: false,
      models: [opus],
    })
    // A disabled provider isn't read, and keeps the built-in list.
    assert.strictEqual(answer.codex.state, 'never_read')

    // Not due again until 12 hours after the read.
    time.advance(CATALOG_MAX_AGE_MS - 1)
    await round(catalog)
    assert.strictEqual(state.reads, 1)
    time.advance(1)
    await round(catalog)
    assert.strictEqual(state.reads, 2)
  })

  test('a failed read keeps the last list and records a fixed code; it is retried after 5 minutes', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    const log = captureLogs(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    time.advance(CATALOG_MAX_AGE_MS)
    state.answers.push(new CatalogReadError('timeout'))
    await round(catalog)
    const failed = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(failed.claude.state, 'failed')
    assert.strictEqual(failed.claude.failure, 'timeout')
    assert.deepEqual(failed.claude.models, [opus])
    assert.strictEqual(failed.claude.read_at, '2026-11-25T22:12:00.000Z')
    assert.notStrictEqual(failed.claude.attempted_at, failed.claude.read_at)

    time.advance(CATALOG_RETRY_MS - 1)
    await round(catalog)
    assert.strictEqual(state.reads, 2)
    // The failure is logged once with its error; a pass that reads nothing is no recovery.
    const runs = () =>
      log.records.filter((record) => String(record.event).startsWith('model_catalog_read_'))
    assert.containSubset(runs(), [
      {
        event: 'model_catalog_read_retrying',
        provider: 'claude',
        authentication: 'subscription',
        error: { code: 'timeout' },
      },
    ])
    time.advance(1)
    await round(catalog)
    assert.strictEqual(state.reads, 3)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'current',
    )
    assert.containSubset(runs()[1], {
      event: 'model_catalog_read_recovered',
      provider: 'claude',
      authentication: 'subscription',
    })
    assert.strictEqual(runs().length, 2)
  })

  test("a provider's own answer opens no failure run, so the next real failure is still logged", async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    const log = captureLogs(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    state.answers.push(new CatalogReadError('signed_out'))
    await round(catalog)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.failure,
      'signed_out',
    )

    time.advance(CATALOG_RETRY_MS)
    state.answers.push(new CatalogReadError('unavailable', { cause: new Error('ECONNRESET') }))
    await round(catalog)
    time.advance(CATALOG_RETRY_MS)
    await round(catalog)
    assert.strictEqual(state.reads, 3)
    const runs = log.records.filter((record) =>
      String(record.event).startsWith('model_catalog_read_'),
    )
    const reads = [
      { event: 'model_catalog_read_retrying', error: { cause: { message: 'ECONNRESET' } } },
      { event: 'model_catalog_read_recovered', provider: 'claude' },
    ]
    assert.strictEqual(runs.length, reads.length)
    for (const [index, expected] of reads.entries()) {
      assert.containSubset(runs[index], expected)
    }
  })

  function recordedClaude(name: string) {
    return (
      JSON.parse(
        readFileSync(
          new URL(`../../../tests/fixtures/model-catalog/${name}`, import.meta.url),
          'utf8',
        ),
      ) as { models: unknown }
    ).models
  }

  const GUEST_VERSION = 'a1'.repeat(16)

  /**
   * A guest whose Claude token default is `GUEST_VERSION` and whose catalogue answers `answer` for
   * the version it is asked to read with.
   */
  function fakeGuest(answer: (versionId: string) => BridgeCatalogAnswer): GuestCatalog {
    return {
      modelCatalog: async (_provider, versionId) => answer(versionId),
      credentialCommand: async () => ({
        provider: 'claude',
        outcome: 'versions',
        kind: 'token',
        default: { version_id: GUEST_VERSION, epoch: '5e'.repeat(16), generation: 1 },
        versions: [],
      }),
    }
  }

  /** A guest reader answering the recorded `initialize` reply the test names, as a CLI list. */
  function recordedGuest(name: { current: string }) {
    const guest = fakeGuest((versionId) => ({
      kind: 'read',
      read: { versionId, source: 'cli', cliVersion: '2.1.319', raw: recordedClaude(name.current) },
    }))
    return guestReader(guest, 'claude')
  }

  test("a guest read from the models endpoint is stored with the read's own source and exact models", async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const page = {
      data: [
        {
          id: 'claude-opus-5-5',
          display_name: 'Claude Opus 5.5',
          capabilities: {
            effort: { supported: true, low: { supported: true }, max: { supported: true } },
          },
        },
        {
          id: 'claude-haiku-4-5-20251001',
          display_name: 'Claude Haiku 4.5',
          capabilities: { effort: { supported: false } },
        },
      ],
      has_more: false,
      last_id: 'claude-haiku-4-5-20251001',
    }
    const reader = guestReader(
      fakeGuest((versionId) => ({
        kind: 'read',
        read: { versionId, source: 'api', cliVersion: null, raw: [page] },
      })),
      'claude',
    )
    // The reader's own source is the CLI's; the read says where this list came from.
    assert.strictEqual(reader.source, 'cli')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    const row = await claudeRow(fixture)
    assert.strictEqual(row?.source, 'api')
    assert.strictEqual(row?.readIn, 'vm')
    assert.strictEqual(row?.signInGeneration, GUEST_VERSION)
    assert.strictEqual(row?.failure, null)
    assert.deepEqual(
      row?.models?.map((model) => [model.id, model.efforts]),
      [
        ['claude-opus-5-5', ['low', 'max']],
        ['claude-haiku-4-5-20251001', []],
      ],
    )
    const answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'current')
    assert.strictEqual(answer.claude.source, 'api')
    assert.strictEqual(answer.claude.cli_version, null)
  })

  test("a guest setup token's alias-only reply is the built-in list with its reason, read again on the 12-hour schedule", async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const reply = { current: 'claude-initialize-offline-2.1.319.json' }
    let reads = 0
    const guest = recordedGuest(reply)
    const reader: CatalogReader = {
      ...guest,
      read: (signal) => {
        reads++
        return guest.read(signal)
      },
    }
    const time = clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    const answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'not_listed')
    assert.strictEqual(answer.claude.failure, 'not_listed')
    assert.strictEqual(answer.claude.builtin, true)
    assert.deepEqual(answer.claude.models, [...BUILT_IN_MODEL_CATALOG.claude])
    assert.strictEqual((await claudeRow(fixture))?.models, null)

    // Not the 5-minute retry a failed read gets: the CLI would answer the same.
    time.advance(CATALOG_RETRY_MS)
    await round(catalog)
    assert.strictEqual(reads, 1)
    time.advance(CATALOG_MAX_AGE_MS - CATALOG_RETRY_MS - 1)
    await round(catalog)
    assert.strictEqual(reads, 1)
    time.advance(1)
    await round(catalog)
    assert.strictEqual(reads, 2)

    // Check again still reads at once, and a full list is stored as usual.
    reply.current = 'claude-initialize-2.1.319.json'
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await round(catalog)
    assert.strictEqual(reads, 3)
    const full = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(full.claude.state, 'current')
    assert.strictEqual(full.claude.failure, null)
    assert.strictEqual(full.claude.builtin, false)
    assert.strictEqual(full.claude.models.length, 13)
  })

  test('an alias-only guest reply after a stored list shows the built-in list and keeps the row', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const reply = { current: 'claude-initialize-2.1.319.json' }
    clock(t)
    const catalog = worker(fixture, () => recordedGuest(reply))
    own(() => closed(catalog))
    await round(catalog)
    assert.strictEqual((await claudeRow(fixture))?.models?.length, 13)

    // A sign-in change marks the list; the reread under it answers only aliases.
    reply.current = 'claude-initialize-offline-2.1.319.json'
    await refreshModelCatalog(fixture.api.pool, fixture.config, {
      provider: 'claude',
      invalidate: true,
    })
    // The same millisecond as the stored read: the recorded outcome, not the time, decides.
    await round(catalog)
    const answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'not_listed')
    assert.strictEqual(answer.claude.builtin, true)
    assert.deepEqual(answer.claude.models, [...BUILT_IN_MODEL_CATALOG.claude])
    assert.strictEqual(answer.claude.source, null)
    assert.strictEqual(answer.claude.read_in, null)
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.models?.length, 13)
    assert.strictEqual(row?.failure, 'not_listed')

    // Check again shows the built-in list as reading, never the superseded list as current.
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    const reading = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(reading.claude.state, 'reading')
    assert.strictEqual(reading.claude.builtin, true)
    assert.deepEqual(reading.claude.models, [...BUILT_IN_MODEL_CATALOG.claude])
  })

  test('Check again after a not-listed answer, with no sign-in change, shows the built-in list reading', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    clock(t)
    const { state, reader } = fakeReader('rev-a')
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)
    state.answers.push({ generation: 'rev-a', cliVersion: '2.1.319', models: [], notListed: true })
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await round(catalog)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'not_listed',
    )

    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    const reading = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(reading.claude.state, 'reading')
    assert.strictEqual(reading.claude.builtin, true)
    assert.strictEqual(reading.claude.failure, 'not_listed')
    assert.deepEqual(reading.claude.models, [...BUILT_IN_MODEL_CATALOG.claude])
  })

  test('a not-listed answer sets the first sign-in baseline when the first poll failed', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    state.generations.push(new CatalogReadError('vm_unreachable'))
    state.answers.push({ generation: 'rev-a', cliVersion: '2.1.319', models: [], notListed: true })
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.failure, 'not_listed')
    assert.strictEqual(row?.latestGeneration, 'rev-a')

    state.generation = 'rev-b'
    time.advance(60_000)
    await round(catalog)
    assert.strictEqual(state.reads, 2)
  })

  test('a not-listed answer passes the sign-in fence: one from an old token is read again', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-b')
    // Read under rev-a, but the token is rev-b by the time it would be recorded.
    state.answers.push({ generation: 'rev-a', cliVersion: '2.1.319', models: [], notListed: true })
    state.answers.push({ generation: 'rev-b', cliVersion: '2.1.319', models: [], notListed: true })
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)
    assert.strictEqual(state.reads, 2)
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.failure, 'not_listed')
    // It sets the baseline, so a later token is a sign-in change that asks for a read at once.
    assert.strictEqual(row?.latestGeneration, 'rev-b')
    state.generation = 'rev-c'
    time.advance(60_000)
    await round(catalog)
    assert.strictEqual(state.reads, 3)
  })

  test("another route's setup-token answer doesn't defer this route's retry", async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('host-a', 'host')
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)
    assert.strictEqual(state.reads, 1)

    // The shared VM's last attempt on this key, from before a profile change.
    await fixture.db.pool.query(
      `UPDATE agent_model_catalog SET failure='not_listed', attempt_in='vm', attempted_at=$4
      WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3 AND provider='claude'`,
      [fixture.config.actorId, fixture.config.targetId, fixture.config.targetContextId, time.now()],
    )
    time.advance(CATALOG_RETRY_MS)
    await round(catalog)
    assert.strictEqual(state.reads, 2)
  })

  test('the API may only read the table and request a refresh, which can invalidate at once', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { reader } = fakeReader('rev-a')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    const receipt = await refreshModelCatalog(fixture.api.pool, fixture.config, {
      provider: 'claude',
      invalidate: true,
    })
    assert.deepEqual(receipt, {
      provider: 'claude',
      authentication: 'subscription',
      stale_sign_in: true,
    })
    const marked = await fixture.db.pool.query(
      'SELECT stale_sign_in, invalidation_seq, refresh_requested_at FROM agent_model_catalog WHERE provider=$1',
      ['claude'],
    )
    assert.strictEqual(marked.rows[0].stale_sign_in, true)
    assert.strictEqual(marked.rows[0].invalidation_seq, '1')
    assert.ok(marked.rows[0].refresh_requested_at)
    const stale = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(stale.claude.state, 'stale_sign_in')
    assert.deepEqual(stale.claude.models, [opus])

    const refused = [
      `UPDATE agent_model_catalog SET stale_sign_in=false`,
      `UPDATE agent_model_catalog SET models='[]'::jsonb`,
      `DELETE FROM agent_model_catalog`,
      `INSERT INTO agent_model_catalog (actor_id,target_id,target_context_id,provider,authentication)
      VALUES ('${fixture.config.actorId}','${fixture.config.targetId}','${fixture.config.targetContextId}','codex','api_key')`,
    ]
    for (const statement of refused) {
      await expect(fixture.api.pool.query(statement), statement).rejects.toMatchObject({
        code: '42501',
      })
    }
    // The runner, which writes the table, can't call the API's function.
    await expect(
      fixture.runner.pool.query('SELECT request_model_catalog_refresh($1,$2,$3,$4,$5,$6)', [
        fixture.config.actorId,
        fixture.config.targetId,
        fixture.config.targetContextId,
        'claude',
        'subscription',
        true,
      ]),
    ).rejects.toMatchObject({ code: '42501' })
  })

  test('a sign-in dialog’s invalidation marks the sign-in method it changed, not the one saved', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { reader } = fakeReader('rev-a')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    async function useAuthentication(authentication: 'subscription' | 'api_key') {
      const saved = await readAgentSettings(fixture.api.pool, fixture.config)
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: saved.revision,
          selection: { provider: 'claude', authentication, model: 'claude-opus-5-5' },
        }),
      )
    }

    // The subscription token is replaced while the API key is the saved method.
    await useAuthentication('api_key')
    const receipt = await refreshModelCatalog(fixture.api.pool, fixture.config, {
      provider: 'claude',
      authentication: 'subscription',
      invalidate: true,
    })
    assert.deepEqual(receipt, {
      provider: 'claude',
      authentication: 'subscription',
      stale_sign_in: true,
    })
    const rows = await fixture.db.pool.query<{ authentication: string; stale_sign_in: boolean }>(
      'SELECT authentication, stale_sign_in FROM agent_model_catalog WHERE provider=$1',
      ['claude'],
    )
    assert.deepEqual(
      rows.rows.filter((row) => row.stale_sign_in).map((row) => row.authentication),
      ['subscription'],
    )

    // Switching back never shows the old token's list as current.
    await useAuthentication('subscription')
    const answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'stale_sign_in')
  })

  test('a refresh request is read and cleared, and one made during the read stays', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { state, reader } = fakeReader('rev-a')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'reading',
    )
    let release!: (read: CatalogRead) => void
    state.answers.push(new Promise((resolve) => (release = resolve)))
    await catalog.pass()
    await readStarted(state, 2)
    // Check again while that read runs: it is answered by a later read, not this one.
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    release({ generation: 'rev-a', cliVersion: '2.1.319', models: [sonnet] })
    await catalog.idle()
    assert.ok((await claudeRow(fixture))?.refreshRequestedAt)
    await round(catalog)
    assert.strictEqual(state.reads, 3)
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.refreshRequestedAt, null)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'current',
    )
  })

  test('a reply read before a guest sign-in change is discarded by the generation check and read again', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { state, reader } = fakeReader('rev-a')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    // The guest commits a new token after the read started, before any invalidation arrives.
    let release!: (read: CatalogRead) => void
    state.answers.push(new Promise((resolve) => (release = resolve)))
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await catalog.pass()
    await readStarted(state, 2)
    state.generation = 'rev-b'
    release({ generation: 'rev-a', cliVersion: '2.1.319', models: [sonnet] })
    await catalog.idle()
    assert.strictEqual(state.reads, 3)
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.signInGeneration, 'rev-b')
    assert.deepEqual(row?.models, [opus])
    assert.strictEqual(row?.staleSignIn, false)
  })

  test('a delayed reply from before an invalidation is discarded and read again', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { state, reader } = fakeReader('rev-a')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    let release!: (read: CatalogRead) => void
    state.answers.push(new Promise((resolve) => (release = resolve)))
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await catalog.pass()
    await readStarted(state, 2)
    // The dialog confirms a new token; the old generation's reply arrives after.
    state.generation = 'rev-b'
    await refreshModelCatalog(fixture.api.pool, fixture.config, {
      provider: 'claude',
      invalidate: true,
    })
    release({ generation: 'rev-a', cliVersion: '2.1.319', models: [sonnet] })
    await catalog.idle()
    assert.strictEqual(state.reads, 3)
    const row = await claudeRow(fixture)
    assert.deepEqual(row?.models, [opus])
    assert.strictEqual(row?.signInGeneration, 'rev-b')
    assert.strictEqual(row?.staleSignIn, false)
  })

  test('an invalidation during a read discards its reply even before the generation moves', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { state, reader } = fakeReader('rev-a')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    let release!: (read: CatalogRead) => void
    state.answers.push(new Promise((resolve) => (release = resolve)))
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await catalog.pass()
    await readStarted(state, 2)
    // The dialog's invalidation lands while the guest still reports the old generation.
    await refreshModelCatalog(fixture.api.pool, fixture.config, {
      provider: 'claude',
      invalidate: true,
    })
    release({ generation: 'rev-a', cliVersion: '2.1.319', models: [sonnet] })
    await catalog.idle()
    assert.strictEqual(state.reads, 3)
    assert.deepEqual((await claudeRow(fixture))?.models, [opus])
  })

  test('a sign-in found by the generation poll marks the list stale and asks for a read', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    // Changed through the guest's management service, without the app's dialog.
    state.generation = 'rev-b'
    state.answers.push(new CatalogReadError('timeout'))
    // A forward wall jump alone does not advance the monotonic generation-poll cadence.
    time.stepWall(120_000)
    await round(catalog)
    assert.equal(state.reads, 1)
    time.advance(59_999)
    await round(catalog)
    assert.strictEqual(state.reads, 1)
    // A backward wall jump does not delay the poll once 60,000 monotonic ms elapse.
    time.stepWall(-120_000)
    time.advance(1)
    await round(catalog)
    // The poll saw it, marked the list and read again; that reread failed.
    assert.strictEqual(state.reads, 2)
    const failed = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(failed.claude.state, 'stale_sign_in')
    // The reread ended, so nothing runs: the list may be read again.
    assert.strictEqual(failed.claude.read_underway, false)
    assert.deepEqual(failed.claude.models, [opus])
    assert.strictEqual((await claudeRow(fixture))?.staleSignIn, true)

    // Still stale until a list read under rev-b is published.
    time.advance(CATALOG_RETRY_MS)
    await round(catalog)
    const current = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(current.claude.state, 'current')
    assert.strictEqual((await claudeRow(fixture))?.signInGeneration, 'rev-b')
  })

  test('a CLI version a turn reports that differs from the stored list asks for a read', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { state, reader } = fakeReader('rev-a')
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    await catalog.cliVersionReported('claude', 'subscription', '2.1.319')
    assert.strictEqual((await claudeRow(fixture))?.refreshRequestedAt, null)
    await catalog.cliVersionReported('claude', 'subscription', '2.1.320')
    assert.ok((await claudeRow(fixture))?.refreshRequestedAt)
    await round(catalog)
    assert.strictEqual(state.reads, 2)
  })

  test('a mode with no route to its key keeps the built-in list and clears its requests', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture, 'api_key')
    clock(t)
    const catalog = worker(fixture, () => undefined, [
      { provider: 'claude', authentication: 'api_key', enabled: true },
    ])
    own(() => closed(catalog))
    // A list a host profile stored for this scope before it moved to the shared VM.
    await fixture.db.pool.query(
      `INSERT INTO agent_model_catalog
        (actor_id,target_id,target_context_id,provider,authentication,models,source,read_in,read_at)
      VALUES ($1,$2,$3,'claude','api_key',$4::jsonb,'api','host',now())`,
      [
        fixture.config.actorId,
        fixture.config.targetId,
        fixture.config.targetContextId,
        JSON.stringify([sonnet]),
      ],
    )
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await round(catalog)
    const answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.deepEqual(answer.claude.models, [...BUILT_IN_MODEL_CATALOG.claude])
    assert.strictEqual(answer.claude.authentication, 'api_key')
    assert.strictEqual(answer.claude.state, 'never_read')
    assert.strictEqual(answer.claude.builtin, true)
  })

  test('on a host profile, an API-key reply is discarded when the key changed during the read', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    own(() => fixture.dispose())
    await claudeOnly(fixture, 'api_key')
    let key = 'sk-ant-api-first'
    const requests: { key: string | null; url: string }[] = []
    const fetcher: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers)
      requests.push({ key: headers.get('x-api-key'), url: String(url) })
      const name = requests.length === 1 ? 'Claude Sonnet 5.5' : 'Claude Opus 5.5'
      const id = requests.length === 1 ? 'claude-sonnet-5-5' : 'claude-opus-5-5'
      // The key is replaced while the first reply is on its way.
      key = 'sk-ant-api-second'
      return Response.json({ data: [{ id, display_name: name }], has_more: false })
    }
    const secret = fixture.config.channelSecret
    const reader = hostClaudeApiReader(secret, () => key, fetcher)
    clock(t)
    const catalog = worker(fixture, () => reader, [
      { provider: 'claude', authentication: 'api_key', enabled: true },
    ])
    own(() => closed(catalog))
    await round(catalog)
    assert.deepEqual(
      requests.map((request) => request.key),
      ['sk-ant-api-first', 'sk-ant-api-second'],
    )
    assert.ok(
      requests.every((request) => request.url.startsWith('https://api.anthropic.com/v1/models?')),
    )
    const row = await claudeRow(fixture, 'api_key')
    assert.deepEqual(
      row?.models?.map((model) => model.id),
      ['claude-opus-5-5'],
    )
    assert.strictEqual(
      row?.signInGeneration,
      apiKeyGeneration(secret, 'claude', 'sk-ant-api-second'),
    )
    // The generation is an HMAC: the key itself is stored nowhere.
    const stored = await fixture.db.pool.query(
      'SELECT row_to_json(c)::text AS text FROM agent_model_catalog c',
    )
    assert.ok(stored.rows.every((value) => !value.text.includes('sk-ant-api')))
    assert.strictEqual(row?.source, 'api')
    assert.strictEqual(row?.readIn, 'host')
  })

  test('a host subscription read uses only the CLI and is stored with no generation or fence', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const root = await mkdtemp(join(tmpdir(), 'catalog-host-'))
    own(() => rm(root, { recursive: true, force: true }))
    const log = join(root, 'state', 'model-catalog', 'model-catalog-cli.log')
    const host = nativeAgentHost({
      INTAKE_AGENT_STATE_ROOT: join(root, 'state'),
      INTAKE_CLAUDE_EXECUTABLE: fakeCli,
      PATH: process.env.PATH,
      HOME: root,
    })
    // A subscription read must never reach a models API.
    let fetched = 0
    const original = globalThis.fetch
    globalThis.fetch = async (...args) => {
      fetched++
      return original(...args)
    }
    own(async () => {
      globalThis.fetch = original
    })
    clock(t)
    const catalog = worker(fixture, () => hostClaudeSubscriptionReader(host))
    own(() => closed(catalog))
    await round(catalog)
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.models?.length, 13)
    assert.strictEqual(row?.signInGeneration, null)
    assert.strictEqual(row?.latestGeneration, null)
    assert.strictEqual(row?.readIn, 'host')
    assert.strictEqual(fetched, 0)
    const frames = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const received = frames.filter((frame) => 'received' in frame).map((frame) => frame.received)
    // Only `initialize`: no user message, so no turn.
    assert.strictEqual(received.length, 1)
    assert.deepEqual((received[0] as { request: unknown }).request, { subtype: 'initialize' })
    const started = frames.find((frame) => 'started' in frame) as { args: string[] }
    assert.ok(started.args.includes('--setting-sources'))
    assert.ok(!started.args.includes('--model'))
  })

  test('the routes answer each provider and accept a refresh through CSRF', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    testCleanup(t).after(() => fixture.dispose())
    await claudeOnly(fixture)
    const read = await fixture.http('/agents/models')
    assert.strictEqual(read.status, 200)
    assert.strictEqual((read.value as { claude: { state: string } }).claude.state, 'never_read')
    const refreshed = await fixture.http('/agents/models/refresh', {
      provider: 'codex',
      invalidate: true,
    })
    assert.strictEqual(refreshed.status, 202)
    assert.deepEqual(refreshed.value, {
      provider: 'codex',
      authentication: 'subscription',
      stale_sign_in: true,
    })
    const reading = await fixture.http('/agents/models')
    type Read = { codex: { state: string; read_underway?: boolean } }
    assert.strictEqual((reading.value as Read).codex.state, 'reading')
    assert.strictEqual((reading.value as Read).codex.read_underway, true)
    // A tab from before read level 3 refuses a field it doesn't know, so it gets none.
    const older = await fixture.http('/agents/models', undefined, undefined, {
      ...clientLevel,
      [READ_LEVEL_HEADER]: '2',
    })
    assert.strictEqual(older.status, 200)
    assert.strictEqual((older.value as Read).codex.state, 'reading')
    assert.ok(!('read_underway' in (older.value as Read).codex))
    const refused = await fixture.http('/agents/models/refresh', { provider: 'codex', token: 'x' })
    assert.strictEqual(refused.status, 400)
  })

  test('a list read on another route is never served, in either direction, even when the new read fails', async (t) => {
    const own = ownedResources(t)
    for (const [profileId, storedIn] of [
      ['shared-vm-agent/3', 'host'],
      ['native-agent/2', 'vm'],
    ] as const) {
      const fixture = await processingFixture({ profileId })
      own(() => fixture.dispose())
      await claudeOnly(fixture)
      await fixture.db.pool.query(
        `INSERT INTO agent_model_catalog
          (actor_id,target_id,target_context_id,provider,authentication,models,source,read_in,read_at)
        VALUES ($1,$2,$3,'claude','subscription',$4::jsonb,'cli',$5,now())`,
        [
          fixture.config.actorId,
          fixture.config.targetId,
          fixture.config.targetContextId,
          JSON.stringify([sonnet]),
          storedIn,
        ],
      )
      const before = await readModelCatalog(fixture.api.pool, fixture.config)
      assert.strictEqual(before.claude.builtin, true, profileId)
      const { state, reader } = fakeReader('rev-a', storedIn === 'vm' ? 'host' : 'vm')
      let fail!: (error: CatalogReadError) => void
      state.answers.push(
        new Promise<CatalogRead>((_resolve, reject) => {
          fail = reject
        }),
      )
      clock(t)
      const catalog = worker(fixture, () => reader)
      own(() => closed(catalog))
      await catalog.pass()
      await readStarted(state, 1)
      // This route's read is running: it says so over the built-in list.
      const reading = await readModelCatalog(fixture.api.pool, fixture.config)
      assert.strictEqual(reading.claude.state, 'reading', profileId)
      assert.strictEqual(reading.claude.builtin, true, profileId)
      fail(new CatalogReadError('timeout'))
      await catalog.idle()
      await catalog.close()
      const after = await readModelCatalog(fixture.api.pool, fixture.config)
      assert.strictEqual(after.claude.builtin, true, profileId)
      assert.deepEqual(after.claude.models, [...BUILT_IN_MODEL_CATALOG.claude])
      assert.strictEqual(after.claude.state, 'never_read', profileId)
      assert.strictEqual(after.claude.failure, 'timeout', profileId)
      assert.strictEqual(after.claude.read_at, null, profileId)
    }
  })

  test('the generation poll runs while a read of the same provider is still in flight', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    let release!: (read: CatalogRead) => void
    state.answers.push(new Promise((resolve) => (release = resolve)))
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await catalog.pass()
    await readStarted(state, 2)
    // The sign-in changes outside the dialogs while that read hangs; the poll still sees it.
    state.generation = 'rev-b'
    time.advance(60_000)
    await catalog.pass()
    for (let i = 0; i < 100 && !(await claudeRow(fixture))?.staleSignIn; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.strictEqual((await claudeRow(fixture))?.staleSignIn, true)
    assert.strictEqual((await claudeRow(fixture))?.latestGeneration, 'rev-b')
    release({ generation: 'rev-a', cliVersion: '2.1.319', models: [sonnet] })
    await catalog.idle()
    await round(catalog)
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.signInGeneration, 'rev-b')
    assert.deepEqual(row?.models, [opus])
  })

  test('a disabled provider with a stored list is still polled for sign-in changes', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    let enabled = true
    const catalog = modelCatalogWorker({
      pool: fixture.runner.pool,
      scope: fixture.config,
      reader: () => reader,
      providers: async () => [{ provider: 'claude', authentication: 'subscription', enabled }],
    })
    own(() => closed(catalog))
    await round(catalog)
    enabled = false
    state.generation = 'rev-b'
    time.advance(60_000)
    // The read the poll requests fails, so the list stays marked as from the earlier sign-in.
    state.answers.push(new CatalogReadError('timeout'))
    await round(catalog)
    assert.strictEqual(state.reads, 2)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'stale_sign_in',
    )
  })

  test('repeated admissions of one CLI version request one read, and an API list none', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    own(() => fixture.dispose())
    await claudeOnly(fixture, 'api_key')
    const fetcher: typeof fetch = async () =>
      Response.json({
        data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }],
        has_more: false,
      })
    const reader = hostClaudeApiReader(
      fixture.config.channelSecret,
      () => 'sk-ant-api-key',
      fetcher,
    )
    const subscription = fakeReader('rev-a')
    clock(t)
    const catalog = worker(
      fixture,
      (key) => (key.authentication === 'api_key' ? reader : subscription.reader),
      [
        { provider: 'claude', authentication: 'api_key', enabled: true },
        { provider: 'codex', authentication: 'subscription', enabled: false },
      ],
    )
    own(() => closed(catalog))
    await round(catalog)
    for (let i = 0; i < 3; i++) {
      await catalog.cliVersionReported('claude', 'api_key', '2.1.319')
    }
    assert.strictEqual((await claudeRow(fixture, 'api_key'))?.refreshRequestedAt, null)

    // A CLI list: the first admission of a new version requests one read, the repeats none.
    const cli = fakeReader('rev-a')
    const other = worker(fixture, () => cli.reader)
    own(() => closed(other))
    await round(other)
    await other.cliVersionReported('claude', 'subscription', '2.1.320')
    await round(other)
    assert.strictEqual(cli.state.reads, 2)
    await other.cliVersionReported('claude', 'subscription', '2.1.320')
    await round(other)
    assert.strictEqual(cli.state.reads, 2)
  })

  test('removing a host API key marks its list stale until a read under a key lands', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    own(() => fixture.dispose())
    await claudeOnly(fixture, 'api_key')
    let key: string | undefined = 'sk-ant-api-first'
    const fetcher: typeof fetch = async () =>
      Response.json({
        data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }],
        has_more: false,
      })
    const reader = hostClaudeApiReader(fixture.config.channelSecret, () => key, fetcher)
    const time = clock(t)
    const catalog = worker(fixture, () => reader, [
      { provider: 'claude', authentication: 'api_key', enabled: true },
    ])
    own(() => closed(catalog))
    await round(catalog)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'current',
    )

    key = undefined
    time.advance(60_000)
    await round(catalog)
    const removed = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(removed.claude.state, 'stale_sign_in')
    assert.strictEqual(removed.claude.models[0].id, 'claude-opus-5-5')

    key = 'sk-ant-api-second'
    time.advance(60_000)
    await round(catalog)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'current',
    )
  })

  test('a read that sampled a sign-in before a poll observed another never makes it current', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-a')
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await round(catalog)

    let release!: (read: CatalogRead) => void
    state.answers.push(new Promise((resolve) => (release = resolve)))
    await refreshModelCatalog(fixture.api.pool, fixture.config, { provider: 'claude' })
    await catalog.pass()
    await readStarted(state, 2)
    // A poll commits rev-b while the read is out; then the guest reports rev-a again.
    state.generation = 'rev-b'
    time.advance(60_000)
    await catalog.pass()
    for (let i = 0; i < 100 && (await claudeRow(fixture))?.latestGeneration !== 'rev-b'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.strictEqual((await claudeRow(fixture))?.staleSignIn, true)
    state.generation = 'rev-a'
    release({ generation: 'rev-a', cliVersion: '2.1.319', models: [sonnet] })
    await catalog.idle()
    // The held reply was discarded; the list is the one read after the observation.
    assert.strictEqual(state.reads, 3)
    assert.deepEqual((await claudeRow(fixture))?.models, [opus])
  })

  test('a CLI version whose refresh request failed is asked for again by the next admission', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { reader } = fakeReader('rev-a')
    let failNextUpdate = false
    const pool = new Proxy(fixture.runner.pool, {
      get(target, property, receiver) {
        if (property === 'query') {
          return (text: unknown, ...rest: unknown[]) => {
            if (
              failNextUpdate &&
              typeof text === 'string' &&
              text.includes('refresh_seq=refresh_seq+1')
            ) {
              failNextUpdate = false
              return Promise.reject(new Error('connection lost'))
            }
            return (target.query as (...args: unknown[]) => unknown).call(target, text, ...rest)
          }
        }
        return Reflect.get(target, property, receiver) as unknown
      },
    })
    clock(t)
    const catalog = modelCatalogWorker({
      pool,
      scope: fixture.config,
      reader: () => reader,
      providers: async () => [
        { provider: 'claude', authentication: 'subscription', enabled: true },
      ],
    })
    own(() => closed(catalog))
    await round(catalog)
    failNextUpdate = true
    await expect(catalog.cliVersionReported('claude', 'subscription', '2.1.320')).rejects.toThrow()
    assert.strictEqual((await claudeRow(fixture))?.refreshRequestedAt, null)
    await catalog.cliVersionReported('claude', 'subscription', '2.1.320')
    assert.ok((await claudeRow(fixture))?.refreshRequestedAt)
  })

  test('removing the host OpenAI key marks the Codex list stale until a read under a key lands', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    own(() => fixture.dispose())
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: '0',
        selection: { provider: 'codex', authentication: 'api_key', model: 'gpt-6.2-sol' },
      }),
    )
    const root = await mkdtemp(join(tmpdir(), 'catalog-codex-key-'))
    own(() => rm(root, { recursive: true, force: true }))
    const host = nativeAgentHost({
      INTAKE_AGENT_STATE_ROOT: join(root, 'state'),
      INTAKE_CODEX_EXECUTABLE: fakeCli,
      PATH: process.env.PATH,
      HOME: root,
      OPENAI_API_KEY: 'sk-openai-first',
    })
    const fetcher: typeof fetch = async () => Response.json({ data: [{ id: 'gpt-6.2-sol' }] })
    const reader = hostCodexApiReader(
      host,
      fixture.config.channelSecret,
      () => host.env.OPENAI_API_KEY,
      fetcher,
    )
    const time = clock(t)
    const catalog = worker(fixture, () => reader, [
      { provider: 'codex', authentication: 'api_key', enabled: true },
    ])
    own(() => closed(catalog))
    await round(catalog)
    const read = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(read.codex.state, 'current')
    assert.strictEqual(read.codex.models.find((model) => model.id === 'gpt-6.2-sol')?.usable, true)

    host.env = { ...host.env, OPENAI_API_KEY: undefined }
    time.advance(60_000)
    await round(catalog)
    const removed = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(removed.codex.state, 'stale_sign_in')
    assert.strictEqual(removed.codex.models.length, 10)

    host.env = { ...host.env, OPENAI_API_KEY: 'sk-openai-second' }
    time.advance(60_000)
    await round(catalog)
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).codex.state,
      'current',
    )
  })

  test("a poll's first observation, landing while the first read is out, fences that read too", async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const { state, reader } = fakeReader('rev-b')
    // The first poll fails, so no generation is known when the first read starts.
    state.generations.push(new CatalogReadError('unavailable'))
    let release!: (read: CatalogRead) => void
    state.answers.push(new Promise((resolve) => (release = resolve)))
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await catalog.pass()
    await readStarted(state, 1)
    // The next poll observes rev-b first; the held read's own check then still says rev-a.
    time.advance(60_000)
    await catalog.pass()
    for (let i = 0; i < 100 && (await claudeRow(fixture))?.latestGeneration !== 'rev-b'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    state.generations.push('rev-a')
    release({ generation: 'rev-a', cliVersion: '2.1.319', models: [sonnet] })
    await catalog.idle()
    const row = await claudeRow(fixture)
    assert.deepEqual(row?.models, [opus])
    assert.strictEqual(row?.signInGeneration, 'rev-b')
  })

  test("another route's attempts and reads aren't shown as this route's", async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const insert = (models: AgentCatalogModelDto[] | null, readIn: string | null) =>
      fixture.db.pool.query(
        `INSERT INTO agent_model_catalog
          (actor_id,target_id,target_context_id,provider,authentication,models,source,read_in,
            attempt_in,read_at,attempted_at,failure)
        VALUES ($1,$2,$3,'claude','subscription',$4::jsonb,$5,$6,'vm',$7,$8,'timeout')
        ON CONFLICT (actor_id,target_id,target_context_id,provider,authentication) DO UPDATE SET
          models=excluded.models, source=excluded.source, read_in=excluded.read_in,
          attempt_in='vm', read_at=excluded.read_at, attempted_at=excluded.attempted_at,
          failure='timeout'`,
        [
          fixture.config.actorId,
          fixture.config.targetId,
          fixture.config.targetContextId,
          models === null ? null : JSON.stringify(models),
          models === null ? null : 'cli',
          readIn,
          // Both before the worker's clock (22:12), list first, so every later attempt is newer.
          models === null ? null : new Date('2026-11-25T21:00:00.000Z'),
          new Date('2026-11-25T21:30:00.000Z'),
        ],
      )

    // A VM attempt that failed before any list was stored.
    await insert(null, null)
    let answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'never_read')
    assert.strictEqual(answer.claude.failure, null)
    assert.strictEqual(answer.claude.attempted_at, null)

    // A host list kept from before, with the VM's later failed attempt.
    await insert([sonnet], 'host')
    answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'current')
    assert.strictEqual(answer.claude.failure, null)
    assert.deepEqual(answer.claude.models, [sonnet])

    // A VM read still marked as running, with nothing requested, isn't this route's read.
    await fixture.db.pool.query(
      `UPDATE agent_model_catalog SET reading_since=$1, reading_in='vm' WHERE provider='claude'`,
      [new Date('2026-11-25T21:40:00.000Z')],
    )
    assert.strictEqual(
      (await readModelCatalog(fixture.api.pool, fixture.config)).claude.state,
      'current',
    )
    await fixture.db.pool.query(
      `UPDATE agent_model_catalog SET reading_since=NULL, reading_in=NULL WHERE provider='claude'`,
    )

    // A host read starts: it is this route's, and the VM failure stays hidden until it ends.
    const { state, reader } = fakeReader('rev-a', 'host')
    let fail!: (error: CatalogReadError) => void
    state.answers.push(
      new Promise<CatalogRead>((_resolve, reject) => {
        fail = reject
      }),
    )
    clock(t)
    const catalog = worker(fixture, () => reader)
    own(() => closed(catalog))
    await catalog.pass()
    await readStarted(state, 1)
    answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'reading')
    assert.strictEqual(answer.claude.failure, null)
    fail(new CatalogReadError('malformed'))
    await catalog.idle()
    answer = await readModelCatalog(fixture.api.pool, fixture.config)
    assert.strictEqual(answer.claude.state, 'failed')
    assert.strictEqual(answer.claude.failure, 'malformed')
  })

  test('an observation waiting on the row lock compares with the generation committed ahead of it', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    testCleanup(t).after(() => fixture.dispose())
    await claudeOnly(fixture)
    const time = clock(t)
    const key = { provider: 'claude', authentication: 'subscription' } as const
    await observeCatalogGeneration(fixture.runner.pool, fixture.config, key, 'rev-a', time.now())
    const competitor = await fixture.db.pool.connect()
    let committed = false
    let observing: Promise<boolean> | undefined
    try {
      await competitor.query('BEGIN')
      // Locks the row without changing it, so only a row lock can make the observer wait.
      await competitor.query(`SELECT 1 FROM agent_model_catalog WHERE provider='claude' FOR UPDATE`)
      const competitorPid = (
        await competitor.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid
      observing = observeCatalogGeneration(
        fixture.runner.pool,
        fixture.config,
        key,
        'rev-x',
        time.now(),
      )
      // Handled from the start, so a rejection while the test polls isn't unhandled; awaited below.
      observing.catch(() => undefined)
      let blocked = false
      for (let i = 0; i < 150 && !blocked; i++) {
        const waiting = await fixture.api.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
          [competitorPid],
        )
        blocked = waiting.rows[0].n > 0
        if (!blocked) {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      }
      assert.ok(blocked, 'the observer waits for the competitor')
      await competitor.query(
        `UPDATE agent_model_catalog SET latest_generation='rev-x', generation_seq=generation_seq+1
        WHERE provider='claude'`,
      )
      await competitor.query('COMMIT')
      committed = true
      // rev-x is what the committed row says, so seeing it again is no sign-in change.
      assert.strictEqual(await observing, false)
    } finally {
      // A client whose rollback failed may still hold the lock, so it is discarded.
      const released =
        committed ||
        (await competitor.query('ROLLBACK').then(
          () => true,
          () => false,
        ))
      competitor.release(!released)
      await observing?.catch(() => undefined)
    }
    const row = await claudeRow(fixture)
    assert.strictEqual(row?.latestGeneration, 'rev-x')
    assert.strictEqual(row?.staleSignIn, false)
  })

  test('overlapping admissions of one new CLI version write one refresh request', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/3' })
    own(() => fixture.dispose())
    await claudeOnly(fixture)
    const { reader } = fakeReader('rev-a')
    // Counts every query the worker sends; once its round is done it sends none of its own, and a
    // report that decides for itself starts by reading the rows.
    let rowReads = 0
    const pool = new Proxy(fixture.runner.pool, {
      get(target, property, receiver) {
        if (property === 'query') {
          return (text: unknown, ...rest: unknown[]) => {
            rowReads++
            return (target.query as (...args: unknown[]) => unknown).call(target, text, ...rest)
          }
        }
        return Reflect.get(target, property, receiver) as unknown
      },
    })
    clock(t)
    const catalog = modelCatalogWorker({
      pool,
      scope: fixture.config,
      reader: () => reader,
      providers: async () => [
        { provider: 'claude', authentication: 'subscription', enabled: true },
      ],
    })
    own(() => closed(catalog))
    await round(catalog)
    const seq = async () =>
      (
        await fixture.api.pool.query<{ refresh_seq: string }>(
          `SELECT refresh_seq FROM agent_model_catalog WHERE provider='claude'`,
        )
      ).rows[0].refresh_seq
    const before = BigInt(await seq())
    const holder = await fixture.db.pool.connect()
    let committed = false
    const reports: Promise<void>[] = []

    /** Starts a report, handled at once so a rejection while the test polls isn't unhandled. */
    const report = () => {
      const reported = catalog.cliVersionReported('claude', 'subscription', '2.1.320')
      reported.catch(() => undefined)
      reports.push(reported)
    }

    try {
      await holder.query('BEGIN')
      await holder.query(`SELECT 1 FROM agent_model_catalog WHERE provider='claude' FOR UPDATE`)
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      const blockedWrites = async () =>
        (
          await fixture.api.pool.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
            [holderPid],
          )
        ).rows[0].n
      // The first report's write is held at the row lock before the others arrive.
      report()
      for (let i = 0; i < 150 && (await blockedWrites()) === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.strictEqual(await blockedWrites(), 1)
      // A report starts reading the rows as it is called, so a follower that decided for itself,
      // rather than joining the request in flight, shows here at once.
      const readsBefore = rowReads
      report()
      report()
      assert.strictEqual(rowReads, readsBefore)
      await holder.query('COMMIT')
      committed = true
      await Promise.all(reports)
    } finally {
      const released =
        committed ||
        (await holder.query('ROLLBACK').then(
          () => true,
          () => false,
        ))
      holder.release(!released)
      await Promise.allSettled(reports)
    }
    assert.strictEqual(BigInt(await seq()) - before, 1n)
  })
})
