import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { connect as connectNet } from 'node:net'
import { createServer as createTlsServer, type TLSSocket } from 'node:tls'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { CatalogReadError, claudeApiModels } from '#/agents/model-catalog/normalise.ts'
import { claudeCatalogReader } from './credentials/credential-catalog.ts'
import { VersionStore } from './credentials/credential-versions.ts'
import {
  CATALOG_FRAME_BYTES,
  CATALOG_PROTOCOL,
  serveModelCatalog,
  type GuestCatalogReader,
} from '#/agents/shared-vm/model-catalog.ts'

useSystemClock()

describe('shared-vm-claude-catalog', () => {
  const token = 'sk-ant-oat01-claude-catalog-sentinel_value'

  // An entry with every key task 1 recorded from Anthropic's `GET /v1/models` for a setup token
  // (the change's notes.md, "Task 1"); the values beside `id`, `display_name` and
  // `capabilities.effort` are representative, since the reader drops them.
  function recordedEntry(id: string, displayName: string, efforts: string[]) {
    const effort: Record<string, unknown> = { supported: efforts.length > 0 }
    for (const level of efforts) {
      effort[level] = { supported: true }
    }
    return {
      type: 'model',
      id,
      display_name: displayName,
      created_at: '2026-10-01T00:00:00Z',
      capabilities: { effort, vision: { supported: true }, citations: { supported: true } },
      deprecated_at: null,
      lifecycle: 'active',
      line: 'claude',
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
      retires_at: null,
    }
  }

  function page(data: unknown[], lastId: string | null, hasMore = false) {
    return { data, has_more: hasMore, first_id: null, last_id: lastId }
  }

  function refusal(message: string) {
    return { type: 'error', error: { type: 'authentication_error', message } }
  }

  interface Seen {
    url: string
    headers: Record<string, string>
  }

  function scriptedFetch(answers: Array<() => Response | Promise<Response>>) {
    const seen: Seen[] = []
    const fetcher: typeof fetch = async (input, init) => {
      seen.push({
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      })
      const next = answers.shift()
      if (!next) {
        throw new Error('unexpected request')
      }
      return next()
    }
    return { fetcher, seen }
  }

  const json = (status: number, body: unknown) => () => Response.json(body, { status })

  async function tokens(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'claude-catalog-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return new VersionStore(join(root, 'claude-versions', 'token'))
  }

  test('a Claude list is every page of the models endpoint, read with the named token version', async (t) => {
    const store = await tokens(t)
    const other = await store.createSecret({
      secret: token + 'other',
      checked: 'provider',
      modelCount: 1,
    })
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    // The default is another version: a read uses only the one it names.
    await store.setDefault(other)
    const first = page(
      [
        recordedEntry('claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium', 'high', 'max']),
        recordedEntry('claude-sonnet-5-5', 'Claude Sonnet 5.5', ['low', 'high']),
      ],
      'claude-sonnet-5-5',
      true,
    )
    const second = page(
      [recordedEntry('claude-haiku-4-5-20251001', 'Claude Haiku 4.5', [])],
      'claude-haiku-4-5-20251001',
    )
    const { fetcher, seen } = scriptedFetch([json(200, first), json(200, second)])

    const read = await claudeCatalogReader(store, fetcher).read(
      AbortSignal.timeout(5000),
      versionId,
    )

    assert.deepEqual(
      seen.map((request) => request.url),
      [
        'https://api.anthropic.com/v1/models?limit=1000',
        'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-sonnet-5-5',
      ],
    )
    for (const request of seen) {
      assert.deepEqual(request.headers, {
        authorization: `Bearer ${token}`,
        'anthropic-version': '2023-06-01',
      })
    }
    assert.strictEqual(read.versionId, versionId)
    assert.strictEqual(read.source, 'api')
    assert.strictEqual(read.cliVersion, null)
    // Each entry is cut down to the fields the normaliser reads.
    assert.deepEqual(read.raw, [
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
                high: { supported: true },
                max: { supported: true },
              },
            },
          },
          {
            id: 'claude-sonnet-5-5',
            display_name: 'Claude Sonnet 5.5',
            capabilities: {
              effort: { supported: true, low: { supported: true }, high: { supported: true } },
            },
          },
        ],
      },
      {
        data: [
          {
            id: 'claude-haiku-4-5-20251001',
            display_name: 'Claude Haiku 4.5',
            capabilities: { effort: { supported: false } },
          },
        ],
      },
    ])
    // The cut-down pages normalise to exact IDs and efforts, not the setup-token state.
    assert.deepEqual(
      claudeApiModels(read.raw as unknown[]).map((model) => [model.id, model.efforts]),
      [
        ['claude-opus-5-5', ['low', 'medium', 'high', 'max']],
        ['claude-sonnet-5-5', ['low', 'high']],
        ['claude-haiku-4-5-20251001', []],
      ],
    )
    assert.ok(!JSON.stringify(read).includes(token))
  })

  test('a full recorded-size list fits the catalogue frame once cut down', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 60,
    })
    // Far more models than task 1's 14, each with every recorded key.
    const entries = Array.from({ length: 200 }, (_, i) =>
      recordedEntry(`claude-model-${i}`, `Claude Model ${i}`, ['low', 'medium', 'high', 'max']),
    )
    const answer = page(entries, 'claude-model-199')
    assert.ok(Buffer.byteLength(JSON.stringify(answer)) > CATALOG_FRAME_BYTES)
    const { fetcher } = scriptedFetch([json(200, answer)])
    const read = await claudeCatalogReader(store, fetcher).read(
      AbortSignal.timeout(5000),
      versionId,
    )
    const framed = {
      model_catalog: { version_id: versionId, source: 'api', cli_version: null, raw: read.raw },
    }
    assert.ok(Buffer.byteLength(JSON.stringify(framed)) < CATALOG_FRAME_BYTES - 4)
  })

  test('a missing version reads as signed out and asks Anthropic nothing', async (t) => {
    const store = await tokens(t)
    const { fetcher, seen } = scriptedFetch([])
    await expect(
      claudeCatalogReader(store, fetcher).read(AbortSignal.timeout(5000), 'c'.repeat(32)),
    ).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof CatalogReadError && error.code === 'signed_out')(value) ===
        true,
    )
    assert.strictEqual(seen.length, 0)
  })

  test('every 401 or 403 is signed out: the CLI fallback ships disabled', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    for (const answer of [
      json(401, refusal('OAuth access token has been revoked.')),
      json(401, refusal('OAuth authentication is currently not supported.')),
      json(403, { type: 'error', error: { type: 'permission_error', message: 'forbidden' } }),
    ]) {
      const { fetcher, seen } = scriptedFetch([answer])
      await expect(
        claudeCatalogReader(store, fetcher).read(AbortSignal.timeout(5000), versionId),
      ).rejects.toSatisfy(
        (value) =>
          ((error) => error instanceof CatalogReadError && error.code === 'signed_out')(value) ===
          true,
      )
      assert.strictEqual(seen.length, 1)
    }
  })

  test('an unreachable or failing models endpoint reads as unavailable', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    for (const answer of [
      () => Promise.reject(new TypeError('fetch failed')),
      json(500, { type: 'error', error: { type: 'api_error', message: 'oops' } }),
    ]) {
      const { fetcher } = scriptedFetch([answer])
      await expect(
        claudeCatalogReader(store, fetcher).read(AbortSignal.timeout(5000), versionId),
      ).rejects.toSatisfy(
        (value) =>
          ((error) => error instanceof CatalogReadError && error.code === 'unavailable')(value) ===
          true,
      )
    }
  })

  /**
   * A catalogue endpoint serving `reader`, and the paired coordinator's side of one connection to
   * it, driven by the test. `close` ends the connection, which the endpoint's cleanup waits for.
   */
  async function pairedCatalog(t: TestHooks, reader: GuestCatalogReader) {
    const root = await mkdtemp(join(tmpdir(), 'catalog-endpoint-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const socketPath = join(root, 'catalog.sock')
    const endpoint = await serveModelCatalog({
      provider: 'claude',
      pairing: await pairing(join(root, 'bench-guest')),
      socketPath,
      reader,
    })
    testCleanup(t).after(() => new Promise<void>((resolve) => endpoint.close(() => resolve())))
    const coordinator = createTlsServer({
      ...(await pairing(join(root, 'bench-coordinator'))),
      requestCert: true,
    })
    testCleanup(t).after(() => coordinator.close())
    coordinator.listen(0, '127.0.0.1')
    await once(coordinator, 'listening')
    const accepted = once(coordinator, 'secureConnection') as Promise<[TLSSocket]>
    const address = coordinator.address()
    assert.ok(address && typeof address === 'object')
    const guest = connectNet(socketPath)
    const host = connectNet(address.port, '127.0.0.1')
    guest.pipe(host).pipe(guest)
    for (const socket of [guest, host]) {
      socket.on('error', () => socket.destroy())
      socket.on('close', () => {
        guest.destroy()
        host.destroy()
      })
    }
    const [socket] = await accepted
    socket.on('error', () => socket.destroy())
    const frames = new Frames(socket)
    assert.deepEqual(await frames.read(), { ready: CATALOG_PROTOCOL, provider: 'claude' })
    return {
      closed: once(guest, 'close'),
      close() {
        guest.destroy()
        socket.destroy()
      },
      async ask(request: Record<string, unknown>) {
        await frames.send(request, CATALOG_FRAME_BYTES)
        return frames.read(CATALOG_FRAME_BYTES)
      },
    }
  }

  test('a catalogue read that fails unexpectedly answers unavailable and keeps its error', async (t) => {
    const versionId = 'e7'.repeat(16)
    const answers: Array<Error | null> = [
      new Error('store_read_failed'),
      new CatalogReadError('signed_out'),
      null,
    ]
    const reader: GuestCatalogReader = {
      async read() {
        const answer = answers.shift()
        if (answer) {
          throw answer
        }
        return { versionId, source: 'api', cliVersion: null, raw: [] }
      },
    }
    const log = captureLogs(t)
    const request = {
      catalog: 'read',
      within_ms: 5000,
      method: 'subscription',
      version_id: versionId,
    }
    const client = await pairedCatalog(t, reader)
    try {
      assert.deepEqual(await client.ask(request), { model_catalog_failure: 'unavailable' })
      // A provider's own answer is a code it already names; only the unexpected one is recorded.
      assert.deepEqual(await client.ask(request), { model_catalog_failure: 'signed_out' })
      assert.ok('model_catalog' in (await client.ask(request)))
    } finally {
      client.close()
    }
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['guest_catalog_read_retrying', 'guest_catalog_read_recovered'],
    )
    assert.containSubset(log.records[0], {
      error: { cause: { message: 'store_read_failed' } },
    })
  })

  test("a Claude read whose body fails keeps the stream's error; a refusal is only its code", async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    // Headers arrive, then the connection resets while the body is read.
    const reset = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error('ECONNRESET'))
          },
        }),
        { status: 200 },
      )
    const { fetcher } = scriptedFetch([reset, json(401, refusal('Invalid bearer token'))])
    const log = captureLogs(t)
    const request = {
      catalog: 'read',
      within_ms: 5000,
      method: 'subscription',
      version_id: versionId,
    }
    const client = await pairedCatalog(t, claudeCatalogReader(store, fetcher))
    try {
      assert.deepEqual(await client.ask(request), { model_catalog_failure: 'unavailable' })
      assert.deepEqual(await client.ask(request), { model_catalog_failure: 'signed_out' })
    } finally {
      client.close()
    }
    assert.containSubset(log.records, [
      {
        event: 'guest_catalog_read_retrying',
        error: { code: 'unavailable', cause: { message: 'ECONNRESET' } },
      },
    ])
    assert.strictEqual(log.records.length, 1)
  })

  test('a version 2 catalogue request names the method and the version, and the answer names it too', async (t) => {
    const versionId = 'e7'.repeat(16)
    const asked: string[] = []
    const reader: GuestCatalogReader = {
      async read(_signal, version) {
        asked.push(version)
        // A reader that answers for another version than it was asked for is not passed on.
        const answered = version === versionId ? version : 'f0'.repeat(16)
        return { versionId: answered, source: 'api', cliVersion: null, raw: [] }
      },
    }
    const good = { catalog: 'read', within_ms: 5000, method: 'subscription', version_id: versionId }
    const client = await pairedCatalog(t, reader)
    try {
      assert.deepEqual(await client.ask(good), {
        model_catalog: { version_id: versionId, source: 'api', cli_version: null, raw: [] },
      })
      const other = 'a2'.repeat(16)
      assert.deepEqual(await client.ask({ ...good, version_id: other }), {
        model_catalog_failure: 'unavailable',
      })
      assert.deepEqual(asked, [versionId, other])
    } finally {
      client.close()
    }

    const refused = [
      // Version 1's requests: a generation-only read, and a read naming no version.
      { catalog: 'generation' },
      { catalog: 'read', within_ms: 5000 },
      { ...good, method: 'unknown' },
      { ...good, version_id: 'not-a-version' },
      { ...good, extra: true },
    ]
    for (const request of refused) {
      const refusing = await pairedCatalog(t, reader)
      try {
        await expect(refusing.ask(request), JSON.stringify(request)).rejects.toThrow()
        await refusing.closed
      } finally {
        refusing.close()
      }
    }
    assert.strictEqual(asked.length, 2)
  })
})
