import { readFileSync } from 'node:fs'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import type { NativeAgentHost } from '#/agents/environment.ts'
import type { BridgeCatalogAnswer, BridgeCommandAnswer } from '#/agents/shared-vm/coordinator.ts'
import type { CredentialCommand } from '#/agents/shared-vm/credentials/credential-command.ts'
import { CatalogReadError, claudeApiModels, codexModels } from './normalise.ts'
import { guestReader, profileCatalogReaders, type GuestCatalog } from './readers.ts'

useSystemClock()

describe('readers: the guest', () => {
  function fixture(name: string) {
    return JSON.parse(
      readFileSync(
        new URL(`../../../tests/fixtures/model-catalog/${name}`, import.meta.url),
        'utf8',
      ),
    ) as Record<string, unknown>
  }

  const claudeOffline = fixture('claude-initialize-offline-2.1.319.json')
  const codexLive = fixture('codex-model-list-0.166.0.json')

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

  test('a guest failure saying not listed is malformed', async () => {
    const guest = fakeGuest(() => ({ kind: 'failure', failure: 'not_listed' }))
    const reader = guestReader(guest.catalog, 'codex')
    const malformed = (error: unknown) =>
      error instanceof CatalogReadError && error.code === 'malformed'
    await expect(reader.read(AbortSignal.timeout(5_000))).rejects.toSatisfy(
      (value) => malformed(value) === true,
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

  test('a VM profile reads every list through its paired guest, and others read none there', () => {
    const { catalog } = fakeGuest(() => assert.fail('nothing is read'))
    const read = (profileId: string, guest?: GuestCatalog) => {
      const readerOf = profileCatalogReaders({
        profileId,
        host: { env: {} } as NativeAgentHost,
        secret: 'synthetic-secret',
        guest,
      })
      return (['claude', 'codex'] as const).flatMap((provider) =>
        (['subscription', 'api_key'] as const).map(
          (authentication) => readerOf({ provider, authentication })?.readIn,
        ),
      )
    }
    assert.deepEqual(read('shared-vm-agent/4', catalog), ['vm', 'vm', 'vm', 'vm'])
    assert.deepEqual(read('native-agent/3', catalog), ['host', 'host', 'host', 'host'])
    const none = [undefined, undefined, undefined, undefined]
    assert.deepEqual(read('shared-vm-agent/4'), none)
    assert.deepEqual(read('synthetic-session/1', catalog), none)
  })
})
