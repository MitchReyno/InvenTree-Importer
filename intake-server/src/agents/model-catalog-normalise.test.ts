import { useSystemClock } from '#test/support/clocks.ts'
import { readFileSync } from 'node:fs'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import {
  CatalogReadError,
  isProviderAnswer,
  checkedCatalog,
  claudeApiModels,
  claudeCliModels,
  codexModels,
  openAiModelIds,
} from '#/agents/model-catalog/normalise.ts'
import { guestReader, type GuestCatalog } from '#/agents/model-catalog/readers.ts'
import type { BridgeCatalogAnswer, BridgeCommandAnswer } from '#/agents/shared-vm/coordinator.ts'
import type { CredentialCommand } from './shared-vm/credentials/credential-command.ts'
import { guestCatalogAnswer } from '#/agents/shared-vm/model-catalog.ts'

useSystemClock()

describe('model-catalog-normalise', () => {
  function fixture(name: string) {
    return JSON.parse(
      readFileSync(new URL(`../../tests/fixtures/model-catalog/${name}`, import.meta.url), 'utf8'),
    ) as Record<string, unknown>
  }

  const claudeLive = fixture('claude-initialize-2.1.319.json')
  const claudeOffline = fixture('claude-initialize-offline-2.1.319.json')
  const codexLive = fixture('codex-model-list-0.166.0.json')

  function refusedAs(run: () => unknown, code: string) {
    {
      let thrown: unknown = undefined
      let didThrow = false
      try {
        run()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.strictEqual(
        ((error) => error instanceof CatalogReadError && error.code === code)(thrown),
        true,
      )
    }
  }

  test('Claude Code 2.1.319: aliases fold into the exact models, 4.x sit in Older', () => {
    const models = claudeCliModels(claudeLive.models)
    // 14 entries, of which `default` and the four short aliases name models listed once.
    assert.strictEqual(models.length, 13)
    const byId = new Map(models.map((model) => [model.id, model]))
    assert.strictEqual(new Set(models.map((model) => model.id)).size, 13)
    // The exact entry's name wins over the alias's "Default (recommended)".
    assert.strictEqual(byId.get('claude-fable-5-2')?.name, 'Fable 5.2')
    assert.strictEqual(byId.get('claude-fable-5-2')?.default, true)
    assert.strictEqual(models.filter((model) => model.default).length, 1)
    // An alias with no exact entry keeps its own versioned name.
    assert.strictEqual(byId.get('claude-opus-5-5')?.name, 'Opus 5.5')
    assert.strictEqual(byId.get('claude-sonnet-5-5')?.name, 'Sonnet 5.5')
    assert.deepEqual(byId.get('claude-sonnet-4-6')?.efforts, ['low', 'medium', 'high', 'max'])
    assert.strictEqual(byId.get('claude-sonnet-4-6')?.older, true)
    // Haiku 4.5 takes no effort.
    assert.deepEqual(byId.get('claude-haiku-4-5-20251001')?.efforts, [])
    assert.strictEqual(byId.get('claude-haiku-4-5-20251001')?.older, true)
    assert.strictEqual(byId.get('claude-sonnet-5')?.older, false)
    for (const model of models) {
      assert.strictEqual(model.default_effort, null)
      assert.strictEqual(model.usable, null)
    }
    assert.deepEqual(
      models.filter((model) => model.older).map((model) => model.id),
      [
        'claude-haiku-4-5-20251001',
        'claude-opus-4-8',
        'claude-opus-4-7',
        'claude-opus-4-6',
        'claude-sonnet-4-6',
      ],
    )
  })

  test("the CLI's offline alias list is refused, so the last good list stays", () => {
    // With the network refused, 2.1.319 answers only its built-in aliases, none by exact ID.
    refusedAs(() => claudeCliModels(claudeOffline.models), 'unavailable')
    // Not the provider's own answer, so the worker keeps a record of it.
    {
      let thrown: unknown = undefined
      let didThrow = false
      try {
        ;(() => claudeCliModels(claudeOffline.models))()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.strictEqual(
        ((error) =>
          !isProviderAnswer(error) &&
          error instanceof CatalogReadError &&
          error.context?.claude_cli_models === 'aliases_only')(thrown),
        true,
      )
    }
  })

  const VERSION_A = 'a1'.repeat(16)
  const EPOCH = '5e'.repeat(16)

  /**
   * A guest whose `list` names `defaultVersion` (null: none) and whose catalogue answers `read`.
   * `asked` records each catalogue request's version, and `commands` each command sent.
   */
  function fakeGuest(
    read: (versionId: string) => BridgeCatalogAnswer,
    defaultVersion: string | null = VERSION_A,
    listAnswer?: BridgeCommandAnswer,
  ) {
    const asked: string[] = []
    const commands: CredentialCommand[] = []
    const catalog: GuestCatalog = {
      async modelCatalog(_provider, versionId) {
        asked.push(versionId)
        return read(versionId)
      },
      async credentialCommand(command) {
        commands.push(command)
        if (listAnswer) {
          return listAnswer
        }
        const fact = { version_id: defaultVersion, epoch: EPOCH, generation: 3 }
        if (command.provider === 'claude') {
          return {
            provider: 'claude',
            outcome: 'versions',
            kind: 'token',
            default: fact,
            versions: [],
          }
        }
        return {
          provider: 'codex',
          outcome: 'versions',
          kind: 'signin',
          default: fact,
          versions: [],
        }
      },
    }
    return { catalog, asked, commands }
  }

  function guestClaude(raw: unknown) {
    const guest = fakeGuest((versionId) => ({
      kind: 'read',
      read: { versionId, source: 'cli', cliVersion: '2.1.319', raw },
    }))
    return guestReader(guest.catalog, 'claude')
  }

  test('an invalid alias folded behind a valid one still makes the reply malformed', async () => {
    const models = (claudeOffline.models as Record<string, unknown>[]).map((entry) =>
      entry.value === 'default' ? { ...entry, displayName: 'x'.repeat(81) } : entry,
    )
    await expect(guestClaude(models).read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'malformed')(value) ===
        true,
    )
  })

  test('an alias list with an entry left out is malformed on the guest route', async () => {
    const models = (claudeOffline.models as Record<string, unknown>[]).map((entry) =>
      entry.value === 'opus' ? { ...entry, resolvedModel: 'opus[1m]' } : entry,
    )
    await expect(guestClaude(models).read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'malformed')(value) ===
        true,
    )
  })

  test('an alias list whose folded entry is invalid is malformed on the guest route', async () => {
    // A lone `default` alias is named by its ID once folded, here past the name limit.
    const id = `claude-${'x'.repeat(86)}`
    const models = [{ value: 'default', resolvedModel: id, displayName: 'Default' }]
    await expect(guestClaude(models).read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'malformed')(value) ===
        true,
    )
  })

  test('on the host an alias-only reply stays unavailable, however its aliases read', () => {
    const invalid = (claudeOffline.models as Record<string, unknown>[]).map((entry) =>
      entry.value === 'default' ? { ...entry, displayName: 'x'.repeat(81) } : entry,
    )
    const leftOut = (claudeOffline.models as Record<string, unknown>[]).map((entry) =>
      entry.value === 'opus' ? { ...entry, resolvedModel: 'opus[1m]' } : entry,
    )
    refusedAs(() => claudeCliModels(invalid), 'unavailable')
    refusedAs(() => claudeCliModels(leftOut), 'unavailable')
  })

  test('only the worker finds a list not listed: a guest failure saying so is refused', async () => {
    expect(() => guestCatalogAnswer({ model_catalog_failure: 'not_listed' })).toThrow(
      expect.objectContaining({
        message: 'invalid_model_catalog',
      }),
    )
    const guest = fakeGuest(() => ({ kind: 'failure', failure: 'not_listed' }))
    const reader = guestReader(guest.catalog, 'codex')
    const malformed = (error: unknown) =>
      error instanceof CatalogReadError && error.code === 'malformed'
    await expect(reader.read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
      (value) => malformed(value) === true,
    )
  })

  test('a version 2 catalogue answer names its version and source, with exact keys', () => {
    const read = { version_id: VERSION_A, source: 'api', cli_version: null, raw: [] }
    assert.deepEqual(guestCatalogAnswer({ model_catalog: read }), {
      kind: 'read',
      read: { versionId: VERSION_A, source: 'api', cliVersion: null, raw: [] },
    })
    const refused = [
      // A version 1 answer, which names a generation.
      { generation: 'rev-a', cli_version: null, raw: [] },
      { ...read, version_id: 'rev-a' },
      { ...read, source: 'host' },
      { ...read, extra: true },
      { version_id: VERSION_A, cli_version: null, raw: [] },
    ]
    for (const answer of refused) {
      expect(() => guestCatalogAnswer({ model_catalog: answer })).toThrow(
        expect.objectContaining({
          message: 'invalid_model_catalog',
        }),
      )
    }
    expect(() => guestCatalogAnswer({ model_catalog_generation: VERSION_A })).toThrow(
      expect.objectContaining({
        message: 'invalid_model_catalog',
      }),
    )
  })

  test('an invalid alias-only reply is malformed, not the setup-token state', async () => {
    const long = (claudeOffline.models as Record<string, unknown>[]).map((entry) => ({
      ...entry,
      displayName: 'x'.repeat(81),
    }))
    await expect(guestClaude(long).read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'malformed')(value) ===
        true,
    )
  })

  test('a guest Claude reply with no usable entry stays unavailable, not the setup-token state', async () => {
    const discarded = [{ value: 'opus[1m]', displayName: 'Opus (1M context)' }]
    for (const raw of [[], discarded]) {
      await expect(guestClaude(raw).read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
        (value) =>
          ((error) => error instanceof CatalogReadError && error.code === 'unavailable')(value) ===
          true,
      )
    }
  })

  test('a guest Claude read answering only aliases lists no models for its setup token', async () => {
    // The guest signs Claude in with a setup token, which 2.1.319 answers with its aliases only.
    const read = await guestClaude(claudeOffline.models).read(AbortSignal.timeout(5_000))
    assert.deepEqual(read, {
      generation: VERSION_A,
      cliVersion: '2.1.319',
      source: 'cli',
      models: [],
      notListed: true,
    })
  })

  test('a guest read is bound to the default version, and its generation is that version', async () => {
    const page = {
      data: [
        { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
        { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' },
      ],
      has_more: false,
      last_id: 'claude-sonnet-4-6',
    }
    const guest = fakeGuest((versionId) => ({
      kind: 'read',
      read: { versionId, source: 'api', cliVersion: null, raw: [page] },
    }))
    const reader = guestReader(guest.catalog, 'claude')
    const read = await reader.read(AbortSignal.timeout(5_000))
    assert.deepEqual(guest.commands, [{ provider: 'claude', action: 'list', kind: 'token' }])
    assert.deepEqual(guest.asked, [VERSION_A])
    // An `api` answer goes through the models-endpoint normaliser and keeps its own source.
    assert.deepEqual(read, {
      generation: VERSION_A,
      cliVersion: null,
      source: 'api',
      models: claudeApiModels([page]),
    })
    assert.strictEqual(await reader.generation(AbortSignal.timeout(5_000)), VERSION_A)

    // Codex asks for its sign-in kind's default.
    const codex = fakeGuest((versionId) => ({
      kind: 'read',
      read: { versionId, source: 'cli', cliVersion: '0.166.0', raw: [codexLive] },
    }))
    const codexRead = await guestReader(codex.catalog, 'codex').read(AbortSignal.timeout(5_000))
    assert.deepEqual(codex.commands, [{ provider: 'codex', action: 'list', kind: 'signin' }])
    assert.strictEqual(codexRead.generation, VERSION_A)
    assert.strictEqual(codexRead.source, 'cli')
    assert.deepEqual(codexRead.models, codexModels([codexLive]))
    const ids = [codexRead.models[0]!.id]
    const keyed = fakeGuest(
      (versionId) => ({
        kind: 'read',
        read: { versionId, source: 'cli', cliVersion: '0.166.0', raw: { pages: [codexLive], ids } },
      }),
      VERSION_A,
      {
        provider: 'codex',
        kind: 'key',
        outcome: 'versions',
        versions: [],
        default: { version_id: VERSION_A, epoch: EPOCH, generation: 1 },
      },
    )
    const list = await guestReader(keyed.catalog, 'codex', 'api_key').read(
      AbortSignal.timeout(5000),
    )
    assert.deepEqual(keyed.commands, [{ provider: 'codex', kind: 'key', action: 'list' }])
    assert.deepEqual(list.models, codexModels([codexLive], new Set(ids)))
    // Codex has no models-endpoint list: an `api` answer for it is refused.
    const codexApi = fakeGuest((versionId) => ({
      kind: 'read',
      read: { versionId, source: 'api', cliVersion: null, raw: [page] },
    }))
    await expect(
      guestReader(codexApi.catalog, 'codex').read(AbortSignal.timeout(5_000)),
    ).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'malformed')(value) ===
        true,
    )
  })

  test('with no default a guest read is signed out and asks the catalogue for nothing', async () => {
    const guest = fakeGuest(() => assert.fail('no catalogue request'), null)
    const reader = guestReader(guest.catalog, 'claude')
    await expect(reader.read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'signed_out')(value) ===
        true,
    )
    assert.deepEqual(guest.asked, [])
    // A sign-out is a generation of its own, so the list read before it is marked stale.
    assert.strictEqual(await reader.generation(AbortSignal.timeout(5_000)), 'signed-out')
  })

  test("a guest list that can't name the default fails the read, as the reason it gives", async () => {
    const cases: [BridgeCommandAnswer, string][] = [
      [{ provider: 'claude', outcome: 'guest_outdated' }, 'guest_outdated'],
      [{ provider: 'claude', outcome: 'vm_unreachable' }, 'vm_unreachable'],
      [{ provider: 'claude', outcome: 'timeout' }, 'timeout'],
      [{ provider: 'claude', outcome: 'busy' }, 'unavailable'],
      [{ provider: 'claude', outcome: 'service_unavailable' }, 'unavailable'],
      [{ provider: 'claude', outcome: 'lost' }, 'unavailable'],
    ]
    for (const [answer, code] of cases) {
      const guest = fakeGuest(() => assert.fail('no catalogue request'), VERSION_A, answer)
      const reader = guestReader(guest.catalog, 'claude')
      const failed = (error: unknown) => error instanceof CatalogReadError && error.code === code
      await expect(reader.read(AbortSignal.timeout(5_000)), answer.outcome).rejects.toSatisfy(
        (value) => failed(value) === true,
      )
      await expect(reader.generation(AbortSignal.timeout(5_000)), answer.outcome).rejects.toSatisfy(
        (value) => failed(value) === true,
      )
      assert.deepEqual(guest.asked, [])
    }
  })

  test('IDs the model ID check refuses fold into their resolved model or are left out', () => {
    const entry = (value: string, resolvedModel: string | undefined, displayName: string) => ({
      value,
      resolvedModel,
      displayName,
      supportsEffort: true,
      supportedEffortLevels: ['low', 'high'],
    })
    const models = claudeCliModels([
      entry('opus[1m]', 'claude-opus-5-5', 'Opus (1M)'),
      entry('claude-opus-5-5', 'claude-opus-5-5', 'Opus 5.5'),
      entry('sonnet[1m]', 'claude-sonnet-5-5[1m]', 'Sonnet (1M)'),
      entry('weird[1m]', undefined, 'Weird'),
    ])
    assert.deepEqual(
      models.map((model) => [model.id, model.name]),
      [['claude-opus-5-5', 'Opus 5.5']],
    )
  })

  test('only 4.x models all sit in Older, and a newer major makes the rest older', () => {
    const entry = (id: string) => ({ value: id, resolvedModel: id, displayName: id })
    assert.ok(
      claudeCliModels([entry('claude-opus-4-8'), entry('claude-sonnet-4-6')]).every(
        (model) => model.older,
      ),
    )
    const mixed = claudeCliModels([entry('claude-opus-7'), entry('claude-opus-6-1')])
    assert.deepEqual(
      mixed.map((model) => model.older),
      [false, true],
    )
  })

  test('malformed Claude replies are refused', () => {
    refusedAs(() => claudeCliModels(undefined), 'malformed')
    refusedAs(() => claudeCliModels([{ value: 'x' }]), 'malformed')
    refusedAs(
      () =>
        claudeCliModels([
          {
            value: 'opus',
            resolvedModel: 'claude-opus-5-5',
            displayName: 'Opus',
            supportsEffort: true,
            supportedEffortLevels: ['HIGH'],
          },
        ]),
      'malformed',
    )
    refusedAs(
      () =>
        claudeCliModels([
          { value: 'claude-x-5', resolvedModel: 'claude-x-5', displayName: 'n'.repeat(81) },
        ]),
      'malformed',
    )
  })

  test('Codex 0.166.0: hidden models are left out, the default and its effort kept', () => {
    const hidden = { ...(codexLive.data as Record<string, unknown>[])[1], hidden: true }
    const data = [...(codexLive.data as unknown[])]
    data[1] = hidden
    const models = codexModels([{ data, nextCursor: null }])
    assert.strictEqual(models.length, 9)
    assert.ok(!models.some((model) => model.id === 'gpt-6.2-astra'))
    const sol = models[0]
    assert.deepEqual(sol, {
      id: 'gpt-6.2-sol',
      name: 'GPT-6.2-Sol',
      older: false,
      default: true,
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      default_effort: 'low',
      usable: null,
    })
    assert.deepEqual(models.find((model) => model.id === 'gpt-6-luna')?.efforts, [
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    assert.ok(models.every((model) => !model.older))
  })

  test('Codex pages are joined in order', () => {
    const data = codexLive.data as unknown[]
    const models = codexModels([
      { data: data.slice(0, 4), nextCursor: 'next' },
      { data: data.slice(4), nextCursor: null },
    ])
    assert.strictEqual(models.length, 10)
    assert.strictEqual(models[4].id, 'gpt-6-astra')
  })

  test('with an API key, each Codex model says whether the key may use it', () => {
    const usable = openAiModelIds({
      object: 'list',
      data: [
        { id: 'gpt-6.2-sol', object: 'model' },
        { id: 'gpt-6-luna', object: 'model' },
      ],
    })
    const models = codexModels([codexLive], usable)
    assert.strictEqual(models.find((model) => model.id === 'gpt-6.2-sol')?.usable, true)
    assert.strictEqual(models.find((model) => model.id === 'gpt-6-luna')?.usable, true)
    assert.strictEqual(models.find((model) => model.id === 'gpt-6.1-terra')?.usable, false)
    refusedAs(() => openAiModelIds({ data: 'x' }), 'malformed')
  })

  test("Anthropic's models API names and efforts", () => {
    const models = claudeApiModels([
      {
        data: [
          {
            id: 'claude-opus-5-5',
            display_name: 'Claude Opus 5.5',
            capabilities: {
              effort: {
                supported: true,
                low: { supported: true },
                medium: { supported: true },
                xhigh: { supported: false },
                max: { supported: true },
              },
            },
          },
          {
            id: 'claude-haiku-4-5-20251001',
            display_name: 'Claude Haiku 4.5',
            capabilities: { effort: { supported: false } },
          },
        ],
        has_more: false,
      },
    ])
    assert.deepEqual(
      models.map((model) => [model.id, model.name, model.efforts, model.older]),
      [
        ['claude-opus-5-5', 'Opus 5.5', ['low', 'medium', 'max'], false],
        ['claude-haiku-4-5-20251001', 'Haiku 4.5', [], true],
      ],
    )
    refusedAs(() => claudeApiModels([{ data: [{ id: 5 }] }]), 'malformed')
  })

  test('a list over the row limit or the model count is refused', () => {
    const many = Array.from({ length: 201 }, (_unused, index) => ({
      id: `gpt-${index}`,
      model: `gpt-${index}`,
      displayName: `GPT ${index}`,
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
    }))
    refusedAs(() => codexModels([{ data: many, nextCursor: null }]), 'malformed')
    const long = Array.from({ length: 200 }, (_unused, index) => ({
      id: `m${index}-${'x'.repeat(120)}`,
      name: 'n'.repeat(80),
      older: false,
      default: false,
      efforts: Array.from({ length: 12 }, () => 'a'.repeat(32)),
      default_effort: null,
      usable: null,
    }))
    refusedAs(() => checkedCatalog(long), 'malformed')
  })
})
