import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { deferred, testCleanup, testStep, type TestHooks } from '@invimport/test-kit'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe, vi } from 'vitest'
import { createServer as httpServer, setGlobalProxyFromEnv } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { FIXTURES } from '#test/support/paths.ts'
import { guestReader } from '#/agents/model-catalog/readers.ts'
import { startManagementProxy } from './provider-proxy.ts'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { connect as connectNet, Server } from 'node:net'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { startCredentialProcess } from './credentials/credential-process.ts'
import { credentialStore, readClaudeToken } from './credentials/claude-credential.ts'
import { VersionStore } from './credentials/credential-versions.ts'
import type { RetireClient } from './credentials/credential-command.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'

useSystemClock()

const startedAt = () => new Date('2026-12-01T02:03:04.005Z')

describe('shared-vm-credential-process', () => {
  /** A turn keeper that holds no version. */
  const idleKeeper: RetireClient = {
    retire: async () => 'retired',
    release: async () => {},
  }

  async function scratch(t: TestHooks) {
    // Short: a Unix socket path is limited to about 100 bytes.
    const root = await mkdtemp(join(tmpdir(), 'cp-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return root
  }

  function paths(root: string, pairDirectory = join(root, 'bench-guest')) {
    return {
      claudeStore: join(root, 'store'),
      claudeVersions: join(root, 'claude-versions'),
      codexVersions: join(root, 'codex-versions'),
      codexThreads: join(root, 'codex-threads'),
      codexState: join(root, 'codex'),
      pairDirectory,
      statusSocket: join(root, 's', 's.sock'),
      commandSocket: join(root, 'c', 'c.sock'),
      catalogSocket: join(root, 'm', 'm.sock'),
      readyFile: join(root, 's', 'ready'),
    }
  }

  /** Every address any server is asked to listen on while `start` runs, and the servers opened. */
  async function listened(t: TestHooks, start: () => Promise<Server[]>) {
    const targets: unknown[] = []
    const listen = Server.prototype.listen
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (
      this: Server,
      ...args: unknown[]
    ) {
      targets.push(args[0])
      return listen.apply(this, args as Parameters<Server['listen']>)
    })
    const servers = await start()
    vi.restoreAllMocks()
    testCleanup(t).after(() =>
      Promise.all(
        servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
      ),
    )
    return { targets, servers }
  }

  /** The relay's byte pump from a guest service socket to the coordinator. */
  async function relaySocket(t: TestHooks, socketPath: string, port: number) {
    const guest = connectNet(socketPath)
    await once(guest, 'connect')
    const host = connectNet(port, '127.0.0.1')
    await once(host, 'connect')
    guest.pipe(host).pipe(guest)
    for (const socket of [guest, host]) {
      socket.on('error', () => socket.destroy())
    }
    testCleanup(t).after(() => {
      guest.destroy()
      host.destroy()
    })
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(`the ${provider} credential process listens only on its paired Unix sockets`, async (t) => {
      const root = await scratch(t)
      await pairedCertificates(root)
      // The container mounts the store directory; the process creates the store in it.
      await mkdir(join(root, 'store'))
      const where = paths(root)
      const { targets } = await listened(t, () =>
        startCredentialProcess(provider, where, async () => undefined, idleKeeper, startedAt),
      )

      const expected = [where.statusSocket, where.commandSocket]
      if (provider === 'codex') {
        expected.push(where.catalogSocket)
      }
      // No port or host: no browser can reach `/personal-runner/claude` or `/personal-runner/codex`.
      assert.deepEqual(targets, expected)
      // Ready once listening, naming this process's start, so a stale file can't pass for it.
      const ready = await readFile(where.readyFile, 'utf8')
      assert.strictEqual(ready, startedAt().toISOString())
    })
  }

  test('paired Codex checks and lists use the API socket and mark pinned CLI models', async (t) => {
    const root = await scratch(t)
    await pairedCertificates(root)
    const where = paths(root)
    const key = 'sk-proj-controlled-fixture'
    const received: boolean[] = []
    let heldHttp = false
    const requested = deferred<void>()
    const releaseHttp = deferred<void>()
    const api = httpsServer(
      {
        cert: await readFile(join(where.pairDirectory, 'cert.pem')),
        key: await readFile(join(where.pairDirectory, 'key.pem')),
      },
      (req, res) => {
        received.push(
          req.method === 'GET' &&
            req.url === '/v1/models' &&
            req.headers.authorization === 'Bearer ' + key,
        )
        res.setHeader('content-type', 'application/json')
        res.setHeader('connection', 'close')
        // A valid endpoint reply larger than the paired catalogue frame. Unrelated IDs
        // must not displace the CLI's usable marks.
        const others = Array.from({ length: 1500 }, (_, i) => ({
          id: 'other-' + String(i).padStart(54, '0'),
          object: 'model',
        }))
        const body = JSON.stringify({
          object: 'list',
          data: [{ id: 'gpt-6.2-sol', object: 'model' }, ...others],
        })
        if (heldHttp) {
          requested.resolve()
          void releaseHttp.promise.then(() => res.end(body))
        } else {
          res.end(body)
        }
      },
    )
    // Terminate CONNECT locally on the management Unix socket. No DNS or upstream dial.
    const gateway = httpServer()
    gateway.on('connect', (req, socket) => {
      if (req.url !== 'bench-guest:443') {
        socket.destroy()
        return
      }
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      api.emit('connection', socket)
    })
    gateway.listen(join(root, 'codex.sock'))
    await once(gateway, 'listening')
    testCleanup(t).after(() => gateway.close())
    const env = { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://127.0.0.1:' + (await freePort()) }
    const restore = setGlobalProxyFromEnv(env)
    testCleanup(t).after(() => restore())
    const old = getCACertificates()
    setDefaultCACertificates([await readFile(join(root, 'ca.pem'), 'utf8')])
    testCleanup(t).after(() => setDefaultCACertificates(old))
    const original = globalThis.fetch
    // Use the disposable guest certificate's own name and the real proxied fetch.
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, options) => {
      assert.strictEqual(input, 'https://api.openai.com/v1/models')
      return original('https://bench-guest/v1/models', options)
    })
    const path = process.env.PATH
    const executable = join(root, 'codex')
    const cliMode = async (mode: string, extra: Record<string, string> = {}) =>
      writeFile(
        executable,
        '#!/usr/bin/env node\nObject.assign(process.env, ' +
          JSON.stringify({ MODEL_CATALOG_MODE: mode, ...extra }) +
          '); require(' +
          JSON.stringify(join(FIXTURES, 'model-catalog-cli.cjs')) +
          ')\n',
        { mode: 0o700 },
      )
    await cliMode('answer')
    const log = captureLogs(t)

    process.env.PATH = root + ':' + path
    testCleanup(t).after(() => {
      process.env.PATH = path
    })
    const servers = await startCredentialProcess(
      'codex',
      where,
      () => startManagementProxy(env, root),
      idleKeeper,
      startedAt,
      undefined,
    )
    testCleanup(t).after(() => {
      for (const server of servers) server.close()
    })
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
    testCleanup(t).after(() => bridge.close())
    await relaySocket(t, where.commandSocket, port)
    await relaySocket(t, where.catalogSocket, port)
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const check = await bridge.credentialCommand(
      { provider: 'codex', kind: 'key', action: 'check', key, owner_id },
      10000,
    )
    assert.ok(check.outcome === 'held', check.outcome)
    // Simulate selection in the disposable store. Checking alone leaves it unselected.
    await new VersionStore(join(where.codexVersions, 'key')).setDefault(check.version_id)
    const list = await guestReader(bridge, 'codex', 'api_key').read(AbortSignal.timeout(10000))
    assert.deepEqual(received, [true, true])
    assert.strictEqual(list.generation, check.version_id)
    assert.strictEqual(list.models.find((model) => model.id === 'gpt-6.2-sol')?.usable, true)
    assert.strictEqual(list.models.find((model) => model.id === 'gpt-6.1-terra')?.usable, false)
    await testStep(t, 'unused CLI descriptions do not overflow the paired frame', async () => {
      await cliMode('large-unused-fields')
      const large = await guestReader(bridge, 'codex', 'api_key').read(AbortSignal.timeout(10000))
      assert.deepEqual(large.models, list.models)
    })
    await testStep(t, 'CLI error fragments never enter guest diagnostics', async () => {
      await cliMode('key-error')
      assert.deepEqual(await bridge.modelCatalog('codex', check.version_id, undefined, 'api_key'), {
        kind: 'failure',
        failure: 'unavailable',
      })
      const output = log.lines.join('\n')
      assert.ok(log.records.some((record) => record.event === 'guest_catalog_read_retrying'))
      assert.ok(!output.includes('fixture catalogue error'))
      assert.ok(!output.includes(key.slice(9, 18)))
      assert.ok(!output.includes('cli_error'))
      assert.ok(output.includes('key_catalogue_cli'))
    })
    await testStep(t, 'deletion while the HTTP read is pending reports signed_out', async () => {
      await cliMode('answer')
      await new VersionStore(join(where.codexVersions, 'key')).setDefault(null)
      heldHttp = true
      const reading = bridge.modelCatalog('codex', check.version_id, undefined, 'api_key')
      await requested.promise
      try {
        assert.strictEqual(
          (
            await bridge.credentialCommand(
              {
                provider: 'codex',
                kind: 'key',
                action: 'delete',
                version_id: check.version_id,
                owner_id,
              },
              10000,
            )
          ).outcome,
          'deleted',
        )
      } finally {
        releaseHttp.resolve()
      }
      assert.deepEqual(await reading, { kind: 'failure', failure: 'signed_out' })
    })
    for (const mode of ['answer', 'key-error']) {
      await testStep(t, 'deletion during the CLI list reports signed_out: ' + mode, async () => {
        heldHttp = false
        const held = await bridge.credentialCommand(
          { provider: 'codex', kind: 'key', action: 'check', key, owner_id },
          10000,
        )
        assert.ok(held.outcome === 'held')
        const gate = join(root, 'cli-release-' + mode)
        const frames = join(root, 'cli-frames-' + mode)
        await writeFile(frames, '')
        await cliMode(mode, {
          MODEL_CATALOG_GATE: gate,
          MODEL_CATALOG_GATE_METHOD: 'model/list',
          MODEL_CATALOG_LOG: frames,
        })
        const reading = bridge.modelCatalog('codex', held.version_id, undefined, 'api_key')
        try {
          const deadline = Date.now() + 5000
          while (!(await readFile(frames, 'utf8')).includes('"method":"model/list"')) {
            assert.ok(Date.now() < deadline, 'CLI reached model/list')
            await delay(10)
          }
          const deleted = await bridge.credentialCommand(
            {
              provider: 'codex',
              kind: 'key',
              action: 'delete',
              version_id: held.version_id,
              owner_id,
            },
            10000,
          )
          assert.strictEqual(deleted.outcome, 'deleted')
        } finally {
          await writeFile(gate, '')
        }
        assert.deepEqual(await reading, { kind: 'failure', failure: 'signed_out' })
      })
    }
  })

  test('a fresh Claude credential process answers a paired status read from the store it creates', async (t) => {
    const root = await scratch(t)
    await pairedCertificates(root)
    await mkdir(join(root, 'store'))
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
    testCleanup(t).after(() => bridge.close())
    const where = paths(root)
    await listened(t, () =>
      startCredentialProcess('claude', where, async () => undefined, idleKeeper, startedAt),
    )

    await relaySocket(t, where.statusSocket, port)
    const status = await bridge.providerStatus()

    assert.strictEqual(status.claude.state, 'not_saved')
  })

  test('a credential process without its pairing listens nowhere', async (t) => {
    const root = await scratch(t)
    await mkdir(join(root, 'store'))
    const { targets, servers } = await listened(t, () =>
      startCredentialProcess(
        'claude',
        paths(root, join(root, 'missing')),
        async () => undefined,
        idleKeeper,
        startedAt,
      ),
    )
    assert.deepEqual(targets, [])
    assert.deepEqual(servers, [])
    await expect(stat(join(root, 's', 'ready'))).rejects.toThrow()
  })

  test("a Claude credential process imports today's stored token as the default before it serves", async (t) => {
    const root = await scratch(t)
    await pairedCertificates(root)
    await mkdir(join(root, 'store'))
    const legacy = credentialStore(join(root, 'store'))
    legacy.change(legacy.status().revision, 'sk-ant-oat01-process-import-sentinel')
    legacy.close()
    const where = paths(root)
    await listened(t, () =>
      startCredentialProcess('claude', where, async () => undefined, idleKeeper, startedAt),
    )
    const versions = await new VersionStore(join(where.claudeVersions, 'token')).list()
    assert.strictEqual(versions.versions.length, 1)
    assert.strictEqual(versions.default, versions.versions[0]!.version_id)
    assert.strictEqual(readClaudeToken(join(root, 'store')), undefined)
  })

  test("a Codex credential process whose keeper can't finish a recorded sign-out never reports ready", async (t) => {
    const root = await scratch(t)
    await pairedCertificates(root)
    await mkdir(join(root, 'store'))
    const where = paths(root)
    const signins = new VersionStore(join(where.codexVersions, 'signin'))
    const signedIn = await signins.create(
      async (home) => writeFile(join(home, 'auth.json'), '{"signed":"in"}'),
      { checked: 'provider', modelCount: null, contentHash: 'signed-in' },
    )
    await signins.setDefault(signedIn)
    await signins.beginChange({ op: 'sign_out', version_id: signedIn })
    let attempts = 0
    const unreachable: RetireClient = {
      retire: async () => {
        attempts += 1
        throw new Error('keeper_retire_closed')
      },
      release: async () => {
        throw new Error('keeper_retire_closed')
      },
    }
    const retry = { delaysMs: [0, 0], sleep: async () => {} }

    await expect(
      startCredentialProcess('codex', where, async () => undefined, unreachable, startedAt, retry),
    ).rejects.toThrow(/keeper_retire_closed/)
    // Tried once and after each delay, then the start failed without serving or reporting ready.
    assert.strictEqual(attempts, 3)
    await expect(stat(where.readyFile)).rejects.toThrow()
    assert.strictEqual((await signins.intent()).pending?.op, 'sign_out')
    assert.strictEqual((await signins.list()).default, signedIn)
  })
})
