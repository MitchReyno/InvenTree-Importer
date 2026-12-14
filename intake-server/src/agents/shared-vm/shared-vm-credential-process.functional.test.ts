import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { connect as connectNet, Server } from 'node:net'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { startCredentialProcess } from '#/agents/shared-vm/credential-process.ts'
import { credentialStore, readClaudeToken } from '#/agents/shared-vm/claude-credential.ts'
import { VersionStore } from '#/agents/shared-vm/credential-versions.ts'
import type { RetireClient } from '#/agents/shared-vm/credential-command.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { describe } from 'node:test'

describe('shared-vm-credential-process', () => {
  /** A turn keeper that holds no version. */
  const idleKeeper: RetireClient = {
    retire: async () => 'retired',
    release: async () => {},
  }

  async function scratch(t: TestContext) {
    // Short: a Unix socket path is limited to about 100 bytes.
    const root = await mkdtemp(join(tmpdir(), 'cp-'))
    t.after(() => rm(root, { recursive: true, force: true }))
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
  async function listened(t: TestContext, start: () => Promise<Server[]>) {
    const targets: unknown[] = []
    const listen = Server.prototype.listen
    t.mock.method(Server.prototype, 'listen', function (this: Server, ...args: unknown[]) {
      targets.push(args[0])
      return listen.apply(this, args as Parameters<Server['listen']>)
    })
    const servers = await start()
    t.mock.restoreAll()
    t.after(() =>
      Promise.all(
        servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
      ),
    )
    return { targets, servers }
  }

  /** The relay's byte pump from the status socket to the coordinator. */
  async function relayStatus(t: TestContext, socketPath: string, port: number) {
    const guest = connectNet(socketPath)
    await once(guest, 'connect')
    const host = connectNet(port, '127.0.0.1')
    await once(host, 'connect')
    guest.pipe(host).pipe(guest)
    for (const socket of [guest, host]) {
      socket.on('error', () => socket.destroy())
    }
    t.after(() => {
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
        startCredentialProcess(provider, where, async () => undefined, idleKeeper),
      )

      const expected = [where.statusSocket, where.commandSocket]
      if (provider === 'codex') {
        expected.push(where.catalogSocket)
      }
      // No port or host: no browser can reach `/personal-runner/claude` or `/personal-runner/codex`.
      assert.deepEqual(targets, expected)
      // Ready once listening, naming this process's start, so a stale file can't pass for it.
      const ready = await readFile(where.readyFile, 'utf8')
      assert.equal(ready, new Date(performance.timeOrigin).toISOString())
    })
  }

  test('a fresh Claude credential process answers a paired status read from the store it creates', async (t) => {
    const root = await scratch(t)
    await pairedCertificates(root)
    await mkdir(join(root, 'store'))
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
    t.after(() => bridge.close())
    const where = paths(root)
    await listened(t, () =>
      startCredentialProcess('claude', where, async () => undefined, idleKeeper),
    )

    await relayStatus(t, where.statusSocket, port)
    const status = await bridge.providerStatus()

    assert.equal(status.claude.state, 'not_saved')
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
      ),
    )
    assert.deepEqual(targets, [])
    assert.deepEqual(servers, [])
    await assert.rejects(stat(join(root, 's', 'ready')))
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
      startCredentialProcess('claude', where, async () => undefined, idleKeeper),
    )
    const versions = await new VersionStore(join(where.claudeVersions, 'token')).list()
    assert.equal(versions.versions.length, 1)
    assert.equal(versions.default, versions.versions[0]!.version_id)
    assert.equal(readClaudeToken(join(root, 'store')), undefined)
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

    await assert.rejects(
      startCredentialProcess('codex', where, async () => undefined, unreachable, retry),
      /keeper_retire_closed/,
    )
    // Tried once and after each delay, then the start failed without serving or reporting ready.
    assert.equal(attempts, 3)
    await assert.rejects(stat(where.readyFile))
    assert.equal((await signins.intent()).pending?.op, 'sign_out')
    assert.equal((await signins.list()).default, signedIn)
  })
})
