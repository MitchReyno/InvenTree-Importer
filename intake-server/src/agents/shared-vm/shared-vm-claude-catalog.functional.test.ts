import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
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
import { CatalogReadError } from '#/agents/model-catalog/normalise.ts'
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

  test('a reflected token never crosses the paired connection, and the next list does', async (t) => {
    const store = await tokens(t)
    const versionId = await store.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 1,
    })
    const list = (name: string) => ({
      data: [{ id: 'claude-opus-5-5', display_name: name }],
      has_more: false,
    })
    const { fetcher } = scriptedFetch([
      json(200, list(`Claude ${token}`)),
      json(200, list('Claude Opus 5.5')),
    ])
    const log = captureLogs(t)
    const request = {
      catalog: 'read',
      within_ms: 5000,
      method: 'subscription',
      version_id: versionId,
    }
    const client = await pairedCatalog(t, claudeCatalogReader(store, fetcher))
    try {
      assert.deepEqual(await client.ask(request), { model_catalog_failure: 'malformed' })
      assert.deepEqual(await client.ask(request), {
        model_catalog: {
          version_id: versionId,
          source: 'api',
          cli_version: null,
          raw: [{ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }] }],
        },
      })
    } finally {
      client.close()
    }
    assert.notInclude(log.lines.join('\n'), token)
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
