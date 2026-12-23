import { useSystemClock } from '#test/support/clocks.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { assert, expect, describe, test, vi } from 'vitest'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  type FileHandle,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deferred, testCleanup } from '@invimport/test-kit'
import { MAX_VERSIONS_PER_KIND, VersionStore } from './credential-versions.ts'
import { credentialCommand, guestCommandAnswer } from './credential-command.ts'
import { keyRunner, keyCatalogReader, sweepIncompleteKeys } from './api-key.ts'

useSystemClock()

describe('shared-vm-api-key', () => {
  test('a failed final publication sync cannot leave an unacknowledged key', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'key-publish-'))
    testCleanup(t).after(() => rm(directory, { recursive: true, force: true }))
    const store = new VersionStore(directory)
    await store.list()
    const handle = await open(directory, 'r')
    const prototype = Object.getPrototypeOf(handle) as FileHandle
    await handle.close()
    const root = await stat(directory)
    const sync = prototype.sync
    let failedId: string | undefined
    vi.spyOn(prototype, 'sync').mockImplementation(async function (this: FileHandle) {
      if (!failedId && (await this.stat()).ino === root.ino) {
        const record = (await readdir(directory)).find((name) => /^[a-f0-9]{32}\.json$/.test(name))
        if (record) {
          failedId = record.slice(0, 32)
          throw new Error('publication sync failed')
        }
      }
      await sync.call(this)
    })
    const run = keyRunner(
      'codex',
      store,
      { retire: async () => 'retired', release: async () => {} },
      async () => Response.json({ data: [] }),
    )
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const check = {
      provider: 'codex',
      kind: 'key',
      action: 'check',
      key: 'sk-proj-publication-fixture',
      owner_id,
    } as const
    assert.strictEqual((await run(check)).outcome, 'unavailable')
    assert.ok(failedId)
    const reopened = new VersionStore(directory)
    assert.deepEqual((await reopened.list()).versions, [])
    assert.strictEqual(await reopened.readSecret(failedId), undefined)
    assert.deepEqual(await readdir(join(directory, 'checks')), [])
    const retry = await run(check)
    assert(retry.outcome === 'held')
    assert.deepEqual(
      (await reopened.list()).versions.map((version) => version.version_id),
      [retry.version_id],
    )
  })

  test('pruning failure preserves the committed provider refusal', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'key-prune-'))
    testCleanup(t).after(() => rm(directory, { recursive: true, force: true }))
    const store = new VersionStore(directory)
    let refused = false
    const run = keyRunner(
      'claude',
      store,
      { retire: async () => 'retired', release: async () => {} },
      async () => (refused ? new Response(null, { status: 403 }) : Response.json({ data: [] })),
    )
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const base = { provider: 'claude', kind: 'key' } as const
    const held = await run({
      ...base,
      action: 'check',
      key: 'sk-ant-api03-prune-fixture',
      owner_id,
    })
    assert(held.outcome === 'held')
    refused = true
    const original = fs.rm
    const mock = vi
      .spyOn(fs, 'rm')
      .mockImplementation(async (...args: Parameters<typeof fs.rm>) => {
        if (String(args[0]).includes('.accepted.')) throw new Error('prune failed')
        return original(...args)
      })
    syncBuiltinESMExports()
    try {
      const result = await run({ ...base, action: 'recheck', version_id: held.version_id })
      assert.ok(result.outcome === 'checked' && result.result === 'refused')
      assert.deepEqual(
        await run({ ...base, action: 'status', version_id: held.version_id }),
        result,
      )
    } finally {
      mock.mockRestore()
      syncBuiltinESMExports()
    }
  })

  test('a failed result sync cannot replace a refusal with acceptance', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'key-result-'))
    testCleanup(t).after(() => rm(directory, { recursive: true, force: true }))
    const store = new VersionStore(directory)
    const base = { provider: 'claude', kind: 'key' } as const
    let refuse = false
    const fetcher = async () =>
      refuse ? new Response(null, { status: 403 }) : Response.json({ data: [] })
    const run = keyRunner(
      'claude',
      store,
      { retire: async () => 'retired', release: async () => {} },
      fetcher,
    )
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const held = await run({ ...base, action: 'check', key: 'sk-ant-api03-abcdefghijk', owner_id })
    assert(held.outcome === 'held')
    const version_id = held.version_id
    const recheck = () => run({ ...base, action: 'recheck', version_id })
    refuse = true
    const refused = await recheck()
    assert.ok(refused.outcome === 'checked' && refused.result === 'refused')
    refuse = false
    const checks = join(directory, 'checks', version_id)
    const handle = await open(checks, 'r')
    const prototype = Object.getPrototypeOf(handle) as FileHandle
    await handle.close()
    const parent = await stat(checks)
    const sync = prototype.sync
    let fail = true
    const renamed = deferred<void>()
    const resume = deferred<void>()
    let pause = false
    vi.spyOn(prototype, 'sync').mockImplementation(async function (this: FileHandle) {
      if (
        fail &&
        (await this.stat()).ino === parent.ino &&
        (await readdir(checks)).some((name) => name.includes('.accepted.'))
      ) {
        fail = false
        if (pause) {
          renamed.resolve()
          await resume.promise
        }
        throw new Error('result sync failed')
      }
      await sync.call(this)
    })
    await expect(recheck()).rejects.toThrow(/result sync failed/)
    assert.deepEqual(await run({ ...base, action: 'status', version_id }), refused)
    fail = true
    pause = true
    const publication = expect(
      keyCatalogReader('claude', new VersionStore(directory), fetcher).read(
        AbortSignal.timeout(3000),
        version_id,
        'api_key',
      ),
    ).rejects.toThrow(/result sync failed/)
    await Promise.race([renamed.promise, publication.then(() => assert.fail('missed rename'))])
    const concurrent = run({ ...base, action: 'status', version_id })
    await new Promise((resolve) => setTimeout(resolve, 100))
    resume.resolve()
    await publication
    assert.deepEqual(await concurrent, refused)
    assert.deepEqual(await run({ ...base, action: 'status', version_id }), refused)
    const retry = await recheck()
    assert.ok(retry.outcome === 'checked' && retry.result === 'accepted')
  })

  test('Claude checks count provider models independently of catalogue storage', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'guest-count-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const store = new VersionStore(join(root, 'key'))
    const data = Array.from({ length: 201 }, (_, i) => ({
      id: 'model-' + i,
      display_name: 'Model ' + i,
    }))
    const fetcher = async () => Response.json({ data, has_more: false })
    const keeper = { retire: async () => 'retired' as const, release: async () => {} }
    const run = keyRunner('claude', store, keeper, fetcher)
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const base = { provider: 'claude', kind: 'key' } as const
    const held = await run({
      ...base,
      action: 'check',
      key: 'sk-ant-api03-aaaaaaaaaaaa',
      owner_id,
    })
    assert(held.outcome === 'held')
    assert(held.provider === 'claude')
    assert.strictEqual(held.model_count, 201)
    const recheck = await run({ ...base, action: 'recheck', version_id: held.version_id })
    assert.ok(recheck.outcome === 'checked' && recheck.result === 'accepted')
    const reader = keyCatalogReader('claude', store, fetcher)
    await expect(
      reader.read(AbortSignal.timeout(3000), held.version_id, 'api_key'),
    ).rejects.toMatchObject({
      code: 'malformed',
    })
    const after = await run({ ...base, action: 'status', version_id: held.version_id })
    assert.ok(after.outcome === 'checked' && after.result === 'accepted')
  })

  test('a checked Claude key its list repeats is held with no list', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'key-reflected-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const key = 'sk-ant-api03-reflected_check_sentinel'
    let name = `Claude ${key}`
    const run = keyRunner(
      'claude',
      new VersionStore(join(root, 'key')),
      { retire: async () => 'retired', release: async () => {} },
      async () => Response.json({ data: [{ id: 'model-one', display_name: name }] }),
    )
    const check = {
      provider: 'claude',
      kind: 'key',
      action: 'check',
      key,
      owner_id: '11111111-1111-4111-8111-111111111111',
    } as const
    const reflected = await run(check)
    assert.ok(reflected.outcome === 'held' && 'models_pages' in reflected)
    assert.isNull(reflected.models_pages)
    assert.notInclude(JSON.stringify(reflected), key)
    name = 'Claude One'
    const ordinary = await run(check)
    assert.ok(ordinary.outcome === 'held' && 'models_pages' in ordinary)
    assert.deepEqual(ordinary.models_pages, [
      { data: [{ id: 'model-one', display_name: 'Claude One' }] },
    ])
  })

  test('a deeply nested Claude response replaces a previous successful check with unavailable', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'key-depth-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const store = new VersionStore(join(root, 'key'))
    const base = { provider: 'claude', kind: 'key' } as const
    let body = '{"data":[{"id":"model-one","display_name":"One"}]}'
    const run = keyRunner(
      'claude',
      store,
      { retire: async () => 'retired', release: async () => {} },
      async () => new Response(body),
    )
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const held = await run({
      ...base,
      action: 'check',
      key: 'sk-ant-api03-abcdefghijk',
      owner_id,
    })
    assert(held.outcome === 'held')
    const deep = '['.repeat(50000) + '0' + ']'.repeat(50000)
    body = '{"data":[{"id":"model-one","capabilities":{"effort":' + deep + '}}]}'
    for (const action of ['recheck', 'status'] as const) {
      const answer = await run({ ...base, action, version_id: held.version_id })
      assert.ok(answer.outcome === 'checked' && answer.result === 'unavailable')
    }
    assert.strictEqual(
      (await run({ ...base, action: 'check', key: 'sk-ant-api03-abcdefghijk', owner_id })).outcome,
      'unavailable',
    )
    assert.strictEqual((await store.list()).versions.length, 1)
  })

  test('only usable keys occupy list slots, including at the version limit', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'key-limit-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const store = new VersionStore(root)
    const base = { provider: 'codex', kind: 'key' } as const
    const run = keyRunner(
      'codex',
      store,
      { retire: async () => 'retired', release: async () => {} },
      async () => Response.json({ data: [] }),
    )
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const check = () => run({ ...base, action: 'check', key: 'sk-proj-capacity-fixture', owner_id })
    const ids = new Set<string>()
    for (let index = 0; index < MAX_VERSIONS_PER_KIND; index++) {
      const held = await check()
      assert(held.outcome === 'held')
      ids.add(held.version_id)
    }
    assert.strictEqual((await check()).outcome, 'version_limit')
    const [id] = ids
    ids.delete(id)
    const path = join(store.path(id), 'secret')
    await rm(path)
    for (const shape of ['absent', 'empty', 'directory']) {
      if (shape === 'empty') await writeFile(path, '')
      if (shape === 'directory') {
        await rm(path)
        await mkdir(path)
      }
      const list = await run({ ...base, action: 'list' })
      assert(list.outcome === 'versions')
      assert.deepEqual(new Set(list.versions.map((item) => item.version_id)), ids)
      for (const action of ['status', 'recheck'] as const) {
        const result = await run({ ...base, action, version_id: id })
        assert.ok(result.outcome === 'checked' && result.result === 'missing')
      }
    }
    await rm(path, { recursive: true })
    assert.strictEqual((await check()).outcome, 'held')
    assert.strictEqual((await check()).outcome, 'version_limit')
  })

  test('a key delete only retires its own version and can finish an interrupted release', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'guest-delete-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const other = new VersionStore(join(root, 'token'))
    const foreign = await other.createSecret({
      secret: 'token-fixture',
      checked: 'provider',
      modelCount: 1,
    })
    const calls: string[] = []
    let busy = false
    let fail = true
    const keeper = {
      async retire(id: string) {
        calls.push('retire ' + id)
        if (busy) return 'in_use' as const
        return 'retired' as const
      },
      async release(id: string) {
        calls.push('release ' + id)
        if (fail) throw new Error('release interrupted')
      },
    }
    const runner = () =>
      keyRunner('claude', new VersionStore(join(root, 'key')), keeper, async () =>
        Response.json({ data: [] }),
      )
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const otherOwner = '22222222-2222-4222-8222-222222222222'
    const base = { provider: 'claude', kind: 'key' } as const
    const remove = (version_id: string, owner = owner_id) =>
      runner()({ ...base, action: 'delete', version_id, owner_id: owner })
    assert.strictEqual((await remove(foreign)).outcome, 'deleted')
    assert.deepEqual(calls, [])
    const held = await runner()({
      ...base,
      action: 'check',
      key: 'sk-ant-api03-abcdefghijk',
      owner_id,
    })
    assert(held.outcome === 'held')
    const id = held.version_id
    assert.strictEqual((await remove(id, otherOwner)).outcome, 'not_owned')
    assert.deepEqual(calls, [])
    const directory = join(root, 'key')
    const handle = await open(directory, 'r')
    const prototype = Object.getPrototypeOf(handle) as FileHandle
    await handle.close()
    const parent = await stat(directory)
    const sync = prototype.sync
    let failSync = true
    vi.spyOn(prototype, 'sync').mockImplementation(async function (this: FileHandle) {
      if (failSync && (await this.stat()).ino === parent.ino) {
        failSync = false
        const entries = await readdir(directory)
        assert.ok(!entries.includes(id) && !entries.includes(id + '.json'))
        throw new Error('delete sync failed')
      }
      await sync.call(this)
    })
    await expect(remove(id)).rejects.toThrow(/delete sync failed/)
    assert.deepEqual(calls, ['retire ' + id])
    calls.length = 0
    await expect(remove(id)).rejects.toThrow(/release interrupted/)
    fail = false
    assert.strictEqual((await remove(id)).outcome, 'deleted')
    assert.strictEqual((await remove(id)).outcome, 'deleted')
    assert.deepEqual(calls, ['retire ' + id, 'release ' + id, 'retire ' + id, 'release ' + id])

    const partial = await runner()({
      ...base,
      action: 'check',
      key: 'sk-ant-api03-abcdefghijk',
      owner_id,
    })
    assert(partial.outcome === 'held')
    // VersionStore.removeFiles stopped at its unrecord checkpoint.
    await rm(join(root, 'key', partial.version_id + '.json'))
    const reopened = new VersionStore(join(root, 'key'))
    assert.strictEqual((await remove(partial.version_id, otherOwner)).outcome, 'not_owned')
    busy = true
    await sweepIncompleteKeys(reopened, keeper)
    assert.ok(await reopened.readSecret(partial.version_id))
    assert.strictEqual((await remove(partial.version_id)).outcome, 'in_use')
    assert.ok(await reopened.readSecret(partial.version_id))
    assert.strictEqual(calls.at(-1), 'retire ' + partial.version_id)
    busy = false
    assert.strictEqual((await remove(partial.version_id)).outcome, 'deleted')
    assert.strictEqual(await reopened.readSecret(partial.version_id), undefined)
  })

  for (const provider of ['claude', 'codex'] as const) {
    test(
      provider + ' preserves a check on paired cancellation and records a provider timeout',
      async (t) => {
        const root = await mkdtemp(join(tmpdir(), 'cancel-key-'))
        testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
        const store = new VersionStore(join(root, 'key'))
        const base = { provider, kind: 'key' } as const
        const run = keyRunner(
          provider,
          store,
          { retire: async () => 'retired', release: async () => {} },
          async () => Response.json({ data: [] }),
        )
        const owner_id = '11111111-1111-4111-8111-111111111111'
        const key = provider === 'claude' ? 'sk-ant-api03-abcdefg12345' : 'sk-proj-abcdefg12345'
        const held = await run({ ...base, action: 'check', key, owner_id })
        assert(held.outcome === 'held')
        const status = () => run({ ...base, action: 'status', version_id: held.version_id })
        const before = await status()
        for (const reason of ['AbortError', 'TimeoutError']) {
          const started = deferred<void>()
          const reader = keyCatalogReader(provider, store, async (_url, options) => {
            const signal = options!.signal!
            started.resolve()
            return new Promise<Response>((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            )
          })
          const controller = new AbortController()
          const pending = reader.read(controller.signal, held.version_id, 'api_key')
          await started.promise
          controller.abort(new DOMException('read ended', reason))
          await expect(pending).rejects.toMatchObject({ code: 'timeout' })
          const after = await status()
          if (reason === 'AbortError') assert.deepEqual(after, before)
          else assert.ok(after.outcome === 'checked' && after.result === 'unavailable')
        }
      },
    )

    test(provider + ' checks, lists and rechecks only the named version', async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'guest-key-'))
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      const store = new VersionStore(join(root, 'key'))
      const keys: string[] = []
      let status = 401
      let body: Buffer | undefined
      const server = createServer((request, response) => {
        keys.push(String(request.headers['x-api-key'] ?? request.headers.authorization))
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(
          body ??
            JSON.stringify({ data: [{ id: 'model-one', display_name: 'One' }], has_more: false }),
        )
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      testCleanup(t).after(() => {
        server.close()
      })
      const address = server.address()
      assert.ok(address && typeof address === 'object')
      const urls: string[] = []
      const fetcher: typeof fetch = (url, options) => {
        urls.push(String(url))
        return fetch('http://127.0.0.1:' + address.port, options)
      }
      const keeper = { retire: async () => 'retired' as const, release: async () => {} }
      const run = keyRunner(provider, store, keeper, fetcher)
      const command = async (fields: Record<string, unknown>) =>
        guestCommandAnswer(
          provider,
          await run(credentialCommand(provider, { provider, kind: 'key', ...fields })),
        )
      const owner_id = '11111111-1111-4111-8111-111111111111'
      const key = provider === 'claude' ? 'sk-ant-api03-aaaaaaaaaaaa' : 'sk-proj-bbbbbbbbbbbb'
      const check = { action: 'check', key, owner_id }
      const wire = { provider, kind: 'key', ...check }
      assert.throws(() =>
        credentialCommand(provider, { ...wire, key: 'sk-ant-oat01-invalid-for-key' }),
      )
      assert.throws(() => credentialCommand(provider, { ...wire, token: key }))
      assert.throws(() =>
        credentialCommand(provider, {
          provider,
          kind: 'key',
          action: 'recheck',
          version_id: 'default',
        }),
      )
      assert.throws(() =>
        guestCommandAnswer(provider, { provider, kind: 'key', outcome: 'refused', key }),
      )
      for (status of [401, 403, 429, 503]) {
        assert.strictEqual((await command(check)).outcome, status < 429 ? 'refused' : 'unavailable')
        assert.strictEqual((await store.list()).versions.length, 0)
      }
      status = 200
      for (const bytes of [[0xff], [0xc3], [0xc0, 0xaf], [0xed, 0xa0, 0x80]]) {
        body = Buffer.concat([
          Buffer.from('{"data":[{"id":"model-'),
          Buffer.from(bytes),
          Buffer.from('","display_name":"One"}],"has_more":false}'),
        ])
        assert.strictEqual(
          (await command(check)).outcome,
          'unavailable',
          'malformed UTF-8 must not publish a key',
        )
        assert.strictEqual((await store.list()).versions.length, 0)
      }
      body = undefined
      const old = await command(check)
      assert.ok(old.outcome === 'held')
      assert.strictEqual((await store.list()).default, null)
      for (const refusal of [401, 403]) {
        const reject = keyRunner(
          provider,
          store,
          keeper,
          async () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new Error('response body unavailable'))
                },
              }),
              { status: refusal },
            ),
        )
        assert.strictEqual((await reject(credentialCommand(provider, wire))).outcome, 'refused')
        const refused = await reject({
          provider,
          kind: 'key',
          action: 'recheck',
          version_id: old.version_id,
        })
        assert.ok(refused.outcome === 'checked' && refused.result === 'refused')
      }
      const pending = deferred<Response>()
      const sent = deferred<void>()
      const delayed = keyRunner(provider, store, keeper, async () => {
        sent.resolve()
        return pending.promise
      })
      const late = delayed({ provider, kind: 'key', action: 'recheck', version_id: old.version_id })
      await sent.promise
      const fresh = await command({ ...check, key: key + '2' })
      pending.resolve(new Response(null, { status: 403 }))
      const finished = await late
      assert.ok(finished.outcome === 'checked' && finished.result === 'refused')
      const previous = await command({ action: 'status', version_id: old.version_id })
      assert.ok(previous.outcome === 'checked' && previous.result === 'refused')
      assert.ok(fresh.outcome === 'held')
      const reader = keyCatalogReader(provider, store, fetcher, async () => ({
        pages: [],
        cliVersion: '1',
      }))
      const concurrent = await Promise.all(
        Array.from({ length: 4 }, () =>
          reader.read(AbortSignal.timeout(3000), old.version_id, 'api_key'),
        ),
      )
      assert.ok(concurrent.every((answer) => answer.versionId === old.version_id))
      const waiting = deferred<Response>()
      const started = deferred<void>()
      const older = keyCatalogReader(provider, store, async () => {
        started.resolve()
        return waiting.promise
      })
      const outstanding = older.read(AbortSignal.timeout(3000), old.version_id, 'api_key')
      await started.promise
      const newer = await command({ action: 'recheck', version_id: old.version_id })
      waiting.resolve(new Response(null, { status: 403 }))
      await expect(outstanding).rejects.toThrow()
      assert.deepEqual(await command({ action: 'status', version_id: old.version_id }), newer)
      const read = await reader.read(AbortSignal.timeout(3000), old.version_id, 'api_key')
      assert.strictEqual(read.versionId, old.version_id)
      assert.strictEqual(keys.at(-1), provider === 'claude' ? key : 'Bearer ' + key)
      assert.ok(!JSON.stringify(read).includes(key))
      if (provider === 'codex') assert.deepEqual(read.raw, { pages: [], ids: [] })
      if (provider === 'codex') {
        const unconfirmed = keyCatalogReader(provider, store, fetcher, async () => {
          throw new ResearchReapPendingError({ cause: new Error(key) })
        })
        await expect(
          unconfirmed.read(AbortSignal.timeout(3000), old.version_id, 'api_key'),
        ).rejects.toSatisfy(
          (value) =>
            ((error: unknown) =>
              error instanceof ResearchReapPendingError && error.cause === undefined)(value) ===
            true,
        )
      }

      if (provider === 'claude') {
        const echo = keyCatalogReader(provider, store, async () =>
          Response.json({
            data: [
              {
                id: 'model-one',
                display_name:
                  key.slice(0, 1) +
                  '\\u' +
                  key.charCodeAt(1).toString(16).padStart(4, '0') +
                  key.slice(2),
              },
            ],
            has_more: false,
          }),
        )
        await expect(
          echo.read(AbortSignal.timeout(3000), old.version_id, 'api_key'),
        ).rejects.toMatchObject({
          code: 'malformed',
        })
      }
      status = 403
      // A restarted reader after clock rollback must still supersede the prior success.
      const earlier = 0
      vi.spyOn(Date, 'now').mockImplementation(() => earlier)
      vi.spyOn(performance, 'now').mockImplementation(() => 0)
      const restarted = keyRunner(provider, new VersionStore(join(root, 'key')), keeper, fetcher)
      const result = await restarted({
        provider,
        kind: 'key',
        action: 'recheck',
        version_id: old.version_id,
      })
      assert.ok(result.outcome === 'checked')
      assert.strictEqual(result.result, 'refused')
      assert.strictEqual(result.checked_at, new Date(earlier).toISOString())
      vi.restoreAllMocks()
      assert.strictEqual(keys.at(-1), provider === 'claude' ? key : 'Bearer ' + key)
      const current = await command({ action: 'status', version_id: fresh.version_id })
      assert.ok(current.outcome === 'checked')
      assert.strictEqual(current.result, 'accepted')
      assert.ok(
        urls.every((url) =>
          url.startsWith(
            provider === 'claude'
              ? 'https://api.anthropic.com/v1/models'
              : 'https://api.openai.com/v1/models',
          ),
        ),
      )
      const list = await command({ action: 'list' })
      assert.ok(list.outcome === 'versions' && list.kind === 'key')
      assert.strictEqual(list.versions.length, 2)
      assert.ok(!JSON.stringify(list).includes(key))
      await rm(join(store.path(fresh.version_id), 'secret'))
      for (const action of ['status', 'recheck']) {
        const missing = await command({ action, version_id: fresh.version_id })
        assert.ok(missing.outcome === 'checked')
        assert.strictEqual(missing.result, 'missing')
      }
      for (let i = 0; i < 2; i++)
        assert.strictEqual(
          (await command({ action: 'delete', version_id: old.version_id, owner_id })).outcome,
          'deleted',
        )
      assert.strictEqual(await store.readSecret(old.version_id), undefined)
      const gone = await command({ action: 'status', version_id: old.version_id })
      assert.ok(gone.outcome === 'checked' && gone.result === 'missing')
    })
  }

  for (const seed of [11, 29, 47, 71]) {
    test('guest check order survives restart and deletion, seed ' + seed, async (t) => {
      let state = seed
      function pick(n: number) {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0
        return Math.floor((state / 2 ** 32) * n)
      }
      const root = await mkdtemp(join(tmpdir(), 'key-order-'))
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      const keeper = { retire: async () => 'retired' as const, release: async () => {} }
      const base = { provider: 'codex', kind: 'key' } as const
      const ok = () => Response.json({ data: [{ id: 'model-one' }] })
      // Reopen the store as a restarted management process would on every observation.
      const owner_id = '11111111-1111-4111-8111-111111111111'
      const management = () => keyRunner('codex', new VersionStore(root), keeper, async () => ok())
      const held = await management()({
        ...base,
        action: 'check',
        key: 'sk-proj-aaaaaaaaaaaa',
        owner_id,
      })
      assert.ok(held.outcome === 'held')
      const version_id = held.version_id
      const pending: Array<{ order: number; refused: boolean; finish: () => Promise<void> }> = []
      let newest = 0
      let expected = 'accepted'
      let deleted = false
      async function observe() {
        const status = await management()({ ...base, action: 'status', version_id })
        assert.ok(status.outcome === 'checked')
        assert.strictEqual(status.result, deleted ? 'missing' : expected)
      }
      async function release() {
        const [item] = pending.splice(pick(pending.length), 1)
        await item.finish()
        if (item.order > newest) {
          newest = item.order
          expected = item.refused ? 'refused' : 'accepted'
        }
        await observe()
      }
      for (let order = 1; order <= 8; order++) {
        const sent = deferred<void>()
        const waiting = deferred<Response>()
        const fetcher = async () => {
          sent.resolve()
          return waiting.promise
        }
        const store = new VersionStore(root)
        const refused = pick(2) === 1
        const catalog = order % 2 === 0
        const operation = catalog
          ? keyCatalogReader('codex', store, fetcher, async () => ({
              pages: [],
              cliVersion: '1',
            })).read(AbortSignal.timeout(10000), version_id, 'api_key')
          : keyRunner('codex', store, keeper, fetcher)({ ...base, action: 'recheck', version_id })
        // HTTP starts after reservation. Vary the order of publication independently.
        await Promise.race([sent.promise, operation.then(() => assert.fail('no provider request'))])
        pending.push({
          order,
          refused,
          finish: async () => {
            waiting.resolve(refused ? new Response(null, { status: 403 }) : ok())
            if (catalog && (deleted || refused)) {
              await expect(operation).rejects.toMatchObject({ code: 'signed_out' })
            } else {
              const result = await operation
              if (deleted) {
                assert.ok(
                  'outcome' in result &&
                    result.outcome === 'checked' &&
                    result.result === 'missing',
                )
              }
            }
          },
        })
        if (pending.length > 2 && pick(2)) await release()
        await observe()
      }
      const remaining = 1 + pick(pending.length - 1)
      while (pending.length > remaining) await release()
      const removed = await management()({
        ...base,
        action: 'delete',
        version_id,
        owner_id,
      })
      assert.strictEqual(removed.outcome, 'deleted')
      deleted = true
      await observe()
      while (pending.length) await release()
    })
  }
})
