import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deferred } from '@invimport/test-kit'
import { VersionStore } from './credential-versions.ts'
import { credentialCommand, guestCommandAnswer } from './credential-command.ts'
import { keyRunner, keyCatalogReader } from './api-key.ts'

describe('shared-vm-api-key', () => {
  for (const provider of ['claude', 'codex'] as const) {
    test(provider + ' checks, lists and rechecks only the named version', async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'guest-key-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const store = new VersionStore(join(root, 'key'))
      const keys: string[] = []
      let status = 401
      const server = createServer((request, response) => {
        keys.push(String(request.headers['x-api-key'] ?? request.headers.authorization))
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({ data: [{ id: 'model-one', display_name: 'One' }], has_more: false }),
        )
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      t.after(() => {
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
      const key = provider === 'claude' ? 'sk-ant-api03-aaaaaaaaaaaa' : 'sk-proj-bbbbbbbbbbbb'
      const check = { action: 'check', key }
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
        assert.equal((await command(check)).outcome, status < 429 ? 'refused' : 'unavailable')
        assert.equal((await store.list()).versions.length, 0)
      }
      status = 200
      const old = await command(check)
      assert.ok(old.outcome === 'held')
      assert.equal((await store.list()).default, null)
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
      await assert.rejects(outstanding)
      assert.deepEqual(await command({ action: 'status', version_id: old.version_id }), newer)
      const read = await reader.read(AbortSignal.timeout(3000), old.version_id, 'api_key')
      assert.equal(read.versionId, old.version_id)
      assert.equal(keys.at(-1), provider === 'claude' ? key : 'Bearer ' + key)
      assert.ok(!JSON.stringify(read).includes(key))
      if (provider === 'codex') assert.deepEqual(read.raw, { pages: [], ids: ['model-one'] })
      status = 403
      // A restarted reader after clock rollback must still supersede the prior success.
      const earlier = Date.now() - 60_000
      t.mock.method(Date, 'now', () => earlier)
      t.mock.method(performance, 'now', () => 0)
      const restarted = keyRunner(provider, new VersionStore(join(root, 'key')), keeper, fetcher)
      const result = await restarted({
        provider,
        kind: 'key',
        action: 'recheck',
        version_id: old.version_id,
      })
      assert.ok(result.outcome === 'checked')
      assert.equal(result.result, 'refused')
      assert.equal(result.checked_at, new Date(earlier).toISOString())
      t.mock.restoreAll()
      assert.equal(keys.at(-1), provider === 'claude' ? key : 'Bearer ' + key)
      const current = await command({ action: 'status', version_id: fresh.version_id })
      assert.ok(current.outcome === 'checked')
      assert.equal(current.result, 'accepted')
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
      assert.equal(list.versions.length, 2)
      assert.ok(!JSON.stringify(list).includes(key))
      for (let i = 0; i < 2; i++)
        assert.equal(
          (await command({ action: 'delete', version_id: old.version_id, in_use_row_exists: true }))
            .outcome,
          'deleted',
        )
      assert.equal(await store.readSecret(old.version_id), undefined)
      const gone = await command({ action: 'status', version_id: old.version_id })
      assert.ok(gone.outcome === 'checked' && gone.result === 'missing')
    })
  }
})
