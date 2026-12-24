import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, test, vi } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import type { CatalogReadError } from '#/agents/model-catalog/normalise.ts'
import type { GuestCatalogReader } from '#/agents/shared-vm/model-catalog.ts'
import { catalogByMethod, keyCatalogReader, keyRunner } from './api-key.ts'
import { VersionStore } from './credential-versions.ts'

useSystemClock()

// The lock another process would wait on; `shared-vm-api-key.functional.test.ts` takes the real one.
vi.mock('node:child_process', async (original) => ({
  ...(await original<object>()),
  spawn: () => {
    const child = new EventEmitter()
    setImmediate(() => child.emit('close', 0))
    return child
  },
}))

describe('a saved API key', () => {
  const KEY = 'sk-proj-held-key-000000000000'
  const [OWNER, STRANGER] = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
  ]
  const base = { provider: 'codex', kind: 'key' } as const
  const models = (...ids: string[]) => ({ data: ids.map((id) => ({ id })) })

  let root = ''
  let store: VersionStore
  let answer: () => Promise<Response>
  let retired: string[] = []
  let outcome: 'retired' | 'in_use' = 'retired'

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'api-key-'))
    store = new VersionStore(join(root, 'key'))
    answer = async () => Response.json(models('gpt-6', 'gpt-6-mini'))
    retired = []
    outcome = 'retired'
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const fetcher = (async () => answer()) as typeof fetch
  const keeper = {
    retire: async (id: string) => {
      retired.push(id)
      return outcome
    },
    release: async () => undefined,
  }
  const run = (command: Parameters<ReturnType<typeof keyRunner>>[0]) =>
    keyRunner('codex', store, keeper, fetcher)(command)
  const check = () => run({ ...base, action: 'check', key: KEY, owner_id: OWNER })
  const list = async () => {
    const listed = await run({ ...base, action: 'list' })
    assert(listed.outcome === 'versions')

    return listed.versions
  }

  /** Saves the key and gives its version. */
  async function held() {
    const saved = await check()
    assert(saved.outcome === 'held')

    return saved.version_id
  }

  /** What a status or recheck says of a version. */
  async function result(action: 'recheck' | 'status', version_id: string) {
    const checked = await run({ ...base, action, version_id })
    assert(checked.outcome === 'checked')

    return checked.result
  }

  const refused = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => undefined,
      (caught: CatalogReadError) => caught,
    )

    return error?.code
  }

  test('a key the provider accepts is held for its owner, with how many models it may use', async () => {
    const saved = await check()
    assert.deepInclude(saved, { outcome: 'held', model_count: 2, checked: 'provider' })
    const [version] = await list()
    assert.deepInclude(version, { model_count: 2, checked: 'provider', owner_id: OWNER })
    assert.notInclude(JSON.stringify([saved, version]), KEY)
  })

  test('a key the provider refuses, or can’t check, is never kept', async () => {
    answer = async () => new Response(null, { status: 401 })
    assert.strictEqual((await check()).outcome, 'refused')
    answer = async () => new Response(null, { status: 503 })
    assert.strictEqual((await check()).outcome, 'unavailable')
    assert.isEmpty(await list())
  })

  test('a recheck replaces what was last known, which status then repeats', async () => {
    const id = await held()
    assert.strictEqual(await result('status', id), 'accepted')
    const replies = [
      [401, 'refused'],
      [503, 'unavailable'],
    ] as const
    for (const [status, expected] of replies) {
      answer = async () => new Response(null, { status })
      assert.strictEqual(await result('recheck', id), expected)
      assert.strictEqual(await result('status', id), expected)
    }
    answer = async () => Response.json(models('gpt-6'))
    assert.strictEqual(await result('recheck', id), 'accepted')
  })

  test('a reply that repeats the key counts as unavailable', async () => {
    const id = await held()
    answer = async () => Response.json(models(KEY))
    assert.strictEqual(await result('recheck', id), 'unavailable')
  })

  test('a key never saved is missing', async () => {
    assert.strictEqual(await result('status', 'a'.repeat(32)), 'missing')
    assert.strictEqual(await result('recheck', 'a'.repeat(32)), 'missing')
  })

  test('only its owner can delete a key, and only once no turn uses it', async () => {
    const id = await held()
    const remove = (owner_id: string) =>
      run({ ...base, action: 'delete', version_id: id, owner_id })
    assert.strictEqual((await remove(STRANGER)).outcome, 'not_owned')
    assert.isEmpty(retired)
    outcome = 'in_use'
    assert.strictEqual((await remove(OWNER)).outcome, 'in_use')
    assert.lengthOf(await list(), 1)
    outcome = 'retired'
    assert.strictEqual((await remove(OWNER)).outcome, 'deleted')
    assert.isEmpty(await list())
    assert.strictEqual((await remove(OWNER)).outcome, 'deleted')
  })

  test('another provider’s command is refused', async () => {
    const error = await run({ ...base, provider: 'claude', action: 'list' }).catch(
      (caught: Error) => caught,
    )
    assert.propertyVal(error, 'message', 'invalid_credential_command')
  })

  describe('its models', () => {
    const builtin = (model: string) => ({
      model,
      displayName: model,
      hidden: false,
      isDefault: model === 'gpt-6',
      supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
      defaultReasoningEffort: 'high',
    })
    const cli = async () => ({
      cliVersion: '1.2.3',
      pages: [{ data: [builtin('gpt-6'), builtin('gpt-5.9')] }],
    })
    const read = (id: string, method: 'api_key' | 'subscription' = 'api_key', codex = cli) =>
      keyCatalogReader('codex', store, fetcher, codex).read(
        new AbortController().signal,
        id,
        method,
      )

    test('are the CLI’s own, marked with those the key may use', async () => {
      const id = await held()
      const catalogue = await read(id)
      assert.deepInclude(catalogue, { versionId: id, source: 'cli', cliVersion: '1.2.3' })
      const { ids, pages } = catalogue.raw as { ids: string[]; pages: { data: object[] }[] }
      assert.deepEqual(ids, ['gpt-6'])
      assert.lengthOf(pages[0].data, 2)
    })

    test('aren’t read for a refused key, a deleted one or a subscription', async () => {
      const id = await held()
      assert.strictEqual(await refused(read(id, 'subscription')), 'unavailable')
      const accepted = answer
      answer = async () => new Response(null, { status: 401 })
      assert.strictEqual(await refused(read(id)), 'signed_out')
      answer = accepted
      assert.strictEqual((await read(id)).versionId, id)
      await run({ ...base, action: 'delete', version_id: id, owner_id: OWNER })
      assert.strictEqual(await refused(read(id)), 'signed_out')
    })

    test('a CLI failure never carries what the CLI said', async () => {
      const id = await held()
      const failing = async () => Promise.reject(new Error(`bad key ${KEY}`))
      const error = await read(id, 'api_key', failing).catch((caught: Error) => caught)
      assert.propertyVal(error, 'code', 'unavailable')
      assert.notInclude(String((error as Error).message), KEY)
      assert.isUndefined((error as Error).cause)
    })
  })

  test('each sign-in method reads its own catalogue', async () => {
    const reader = (name: string): GuestCatalogReader => ({
      read: async (_signal, versionId) => ({
        versionId,
        source: 'cli',
        cliVersion: name,
        raw: null,
      }),
    })
    const both = catalogByMethod(reader('subscription'), reader('key'))
    const { signal } = new AbortController()
    assert.strictEqual((await both.read(signal, 'v', 'api_key')).cliVersion, 'key')
    assert.strictEqual((await both.read(signal, 'v', 'subscription')).cliVersion, 'subscription')
  })
})
