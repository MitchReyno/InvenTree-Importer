import { useSystemClock } from '#test/support/clocks.ts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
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
})
