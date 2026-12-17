import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import type { KeyCommand, GuestCommandAnswer } from './credentials/credential-command.ts'
import { assert, test, describe, vi } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { connect as connectNet } from 'node:net'
import { connect as connectTls, createServer as createTlsServer, type TLSSocket } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { CLAUDE_TOKEN_PATTERN as CONTRACT_TOKEN_PATTERN, Id } from '@invimport/contracts'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { CodexAccount } from './credentials/codex-login.ts'
import { defaultOf, VersionStore } from './credentials/credential-versions.ts'
import {
  CLAUDE_TOKEN_PATTERN,
  COMMAND_FRAME_LIMIT,
  COMMAND_PROTOCOL,
  claudeVersionRunner,
  codexCommandRunner,
  legacyRevision,
  serveCredentialCommands,
  type CommandRunner,
} from './credentials/credential-command.ts'
import { captureLogs } from '#test/support/logs.ts'

useSystemClock()

describe('shared-vm-credential-command', () => {
  const token = 'sk-ant-oat01-credential-command-sentinel'
  const replacement = 'sk-ant-oat01-credential-command-replacement'
  const loginId = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const device = {
    type: 'chatgptDeviceCode',
    loginId,
    verificationUrl: 'https://auth.openai.com/codex/device',
    userCode: 'ABCD-1234',
  }

  async function scratch(t: TestHooks, prefix: string) {
    const root = await mkdtemp(join(tmpdir(), prefix))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return root
  }

  /** A paired coordinator bridge, as the session worker runs it. */
  async function coordinator(t: TestHooks, root: string) {
    await pairedCertificates(root)
    const port = await freePort()
    const log = captureLogs(t)
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts: [],
    })
    testCleanup(t).after(() => bridge.close())
    return { bridge, port, log }
  }

  /** The relay's byte pump: the command socket's bytes to `port` and back. */
  async function relay(t: TestHooks, socketPath: string, port: number) {
    const guest = connectNet(socketPath)
    await once(guest, 'connect')
    const host = connectNet(port, '127.0.0.1')
    await once(host, 'connect')
    guest.pipe(host).pipe(guest)
    const closed = Promise.all([once(guest, 'close'), once(host, 'close')])
    for (const socket of [guest, host]) {
      socket.on('error', () => socket.destroy())
      socket.on('close', () => {
        guest.destroy()
        host.destroy()
      })
    }
    testCleanup(t).after(() => {
      guest.destroy()
      host.destroy()
    })
    return { closed }
  }

  /** A credential process's command endpoint, in its own private socket directory. */
  async function commandService(
    t: TestHooks,
    root: string,
    provider: 'claude' | 'codex',
    run: CommandRunner,
  ) {
    // Short: a Unix socket path is limited to about 100 bytes.
    const socketPath = join(root, provider[0] + 'c', 'c.sock')
    const server = await serveCredentialCommands({
      provider,
      pairing: await pairing(join(root, 'bench-guest')),
      socketPath,
      run,
    })
    testCleanup(t).after(() => new Promise<void>((resolve) => server.close(() => resolve())))
    return socketPath
  }

  /** Claude's token versions, with a keeper that holds nothing and a check that accepts. */
  async function claudeStore(t: TestHooks, root: string) {
    const directory = join(root, 'claude-versions', 'token')
    const versions = new VersionStore(directory)
    const log = captureLogs(t)
    const runner = claudeVersionRunner({
      store: versions,
      check: async () => ({ outcome: 'accepted', modelCount: 1 }),
      keeper: { retire: async () => 'retired', release: async () => {} },
    })
    const store = {
      directory,
      versions,
      runner,
      log,
      async revision() {
        return legacyRevision(await versions.list())
      },
      /** The default version's token, as the turn keeper would mount it, or undefined. */
      async token() {
        const chosen = (await versions.list()).default
        return chosen ? readFile(join(versions.path(chosen), 'secret'), 'utf8') : undefined
      },
      async save(secret: string) {
        const id = await versions.createSecret({ secret, checked: 'unchecked', modelCount: null })
        await versions.setDefault(id)
      },
    }
    return { directory, store }
  }

  /** A turn relay's lane offer, as it waits between turns (`relay.mjs`, `LANE_OFFER`). */
  async function laneOffer(t: TestHooks, port: number, provider: 'claude' | 'codex') {
    const socket = connectNet(port, '127.0.0.1')
    testCleanup(t).after(() => socket.destroy())
    socket.on('error', () => socket.destroy())
    await once(socket, 'connect')
    socket.write(`bench-lane/2 ${provider} subscription plain\n`)
    return socket
  }

  /** A command connection greeting with `ready`; it drops the first command it is sent. */
  async function commandPeer(
    t: TestHooks,
    root: string,
    port: number,
    ready: string,
    provider: string,
  ) {
    const socket = connectTls({
      ...(await pairing(join(root, 'bench-guest'))),
      port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    testCleanup(t).after(() => socket.destroy())
    socket.on('error', () => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({ ready, provider })
    void frames
      .read(COMMAND_FRAME_LIMIT)
      .then(() => socket.destroy())
      .catch(() => socket.destroy())
    return socket
  }

  async function waitFor(check: () => boolean | Promise<boolean>, what: string, withinMs = 2000) {
    const until = Date.now() + withinMs
    while (Date.now() < until) {
      if (await check()) {
        return
      }
      await delay(10)
    }
    assert.fail('timed out waiting for ' + what)
  }

  function fakeCodexRpc() {
    const calls: string[] = []
    const rpc = () => ({
      initialize: async () => {},
      close: async () => {},
      connected: async () => false,
      request: async (method: string) => {
        calls.push(method)
        return method === 'account/login/start' ? device : {}
      },
    })
    return { calls, rpc }
  }

  test('the guest accepts the token shape the contract accepts, and no other', () => {
    assert.strictEqual(CLAUDE_TOKEN_PATTERN.source, CONTRACT_TOKEN_PATTERN)
  })

  test('a paired token recheck names the held version without promoting or duplicating it', async (t) => {
    const root = await scratch(t, 'cmd-token-recheck-')
    const { bridge, port } = await coordinator(t, root)
    const { store } = await claudeStore(t, root)
    await relay(t, await commandService(t, root, 'claude', store.runner), port)
    const provider = 'claude'
    const kind = 'token'
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const hold = await bridge.credentialCommand(
      { provider, action: 'check', kind, token, owner_id },
      2000,
    )
    assert.ok(hold.outcome === 'held')
    const before = await store.versions.list()
    const version_id = hold.version_id
    const check = (id: string) =>
      bridge.credentialCommand({ provider, kind, action: 'recheck', version_id: id }, 2000)
    assert.deepEqual(await check(version_id), {
      provider,
      outcome: 'rechecked',
      version_id,
      result: 'accepted',
    })
    const missing = 'b'.repeat(32)
    assert.deepEqual(await check(missing), {
      provider,
      outcome: 'rechecked',
      version_id: missing,
      result: 'missing',
    })
    assert.deepEqual(await store.versions.list(), before)
  })

  test('a paired save at the current revision is stored and answered without the token', async (t) => {
    const root = await scratch(t, 'cmd-save-')
    const { bridge, port } = await coordinator(t, root)
    const { store } = await claudeStore(t, root)
    const socketPath = await commandService(t, root, 'claude', store.runner)
    await relay(t, socketPath, port)

    const read = await bridge.credentialCommand({ provider: 'claude', action: 'read' }, 2000)
    assert.ok(read.outcome === 'read')
    assert.strictEqual(read.saved, false)

    const saved = await bridge.credentialCommand(
      { provider: 'claude', action: 'save', revision: read.revision, token },
      2000,
    )
    assert.ok(saved.outcome === 'saved')
    assert.notStrictEqual(saved.revision, read.revision)
    assert.strictEqual(saved.revision, await store.revision())
    assert.ok(!JSON.stringify(saved).includes(token))
    // Later launches read the new token.
    assert.strictEqual(await store.token(), token)

    const removed = await bridge.credentialCommand(
      { provider: 'claude', action: 'remove', revision: saved.revision },
      2000,
    )
    assert.ok(removed.outcome === 'removed')
    assert.strictEqual(await store.token(), undefined)
  })

  test('a save at a stale revision writes nothing and is not success', async (t) => {
    const root = await scratch(t, 'cmd-stale-')
    const { bridge, port } = await coordinator(t, root)
    const { store } = await claudeStore(t, root)
    const first = await store.revision()
    await store.save(token)
    const socketPath = await commandService(t, root, 'claude', store.runner)
    await relay(t, socketPath, port)

    const stale = await bridge.credentialCommand(
      { provider: 'claude', action: 'save', revision: first, token: replacement },
      2000,
    )
    assert.deepEqual(stale, { provider: 'claude', outcome: 'stale' })
    assert.strictEqual(await store.token(), token)
  })

  test('a remove the store fails is unavailable: the revision stays and no output names the error', async (t) => {
    const root = await scratch(t, 'cmd-fail-')
    const { bridge, port, log } = await coordinator(t, root)
    const { directory, store } = await claudeStore(t, root)
    await store.save(token)
    const revision = await store.revision()
    const socketPath = await commandService(t, root, 'claude', store.runner)
    await relay(t, socketPath, port)
    let output = ''
    const capture = (chunk: string | Uint8Array) => {
      output += String(chunk)
      return true
    }
    vi.spyOn(process.stdout, 'write').mockImplementation(capture)
    vi.spyOn(process.stderr, 'write').mockImplementation(capture)

    // A store that can't be written: the remove fails before the default moves.
    await chmod(directory, 0o500)
    testCleanup(t).after(() => chmod(directory, 0o700).catch(() => undefined))
    const failed = await bridge.credentialCommand(
      { provider: 'claude', action: 'remove', revision },
      2000,
    )

    assert.deepEqual(failed, { provider: 'claude', outcome: 'unavailable' })
    await chmod(directory, 0o700)
    assert.strictEqual(await store.revision(), revision)
    assert.strictEqual(await store.token(), token)
    assert.strictEqual(output.includes(token), false)
    assert.strictEqual([...log.lines, ...store.log.lines].join('').includes(token), false)

    // The failed write left nothing open: the same remove now succeeds.
    const removed = await bridge.credentialCommand(
      { provider: 'claude', action: 'remove', revision },
      2000,
    )
    assert.ok(removed.outcome === 'removed')
    assert.strictEqual(await store.token(), undefined)
  })

  test('only the paired coordinator gets a command through, and nothing changes otherwise', async (t) => {
    const root = await scratch(t, 'cmd-impostor-')
    await pairedCertificates(root)
    const { store } = await claudeStore(t, root)
    const socketPath = await commandService(t, root, 'claude', store.runner)
    const other = join(root, 'other')
    await mkdir(other)
    await pairedCertificates(other)
    const impostorRevision = await store.revision()

    // A server with the guest's own identity, and one from another pairing: neither is the paired
    // coordinator, so the guest's handshake fails and no greeting or answer is sent.
    for (const identity of [join(root, 'bench-guest'), join(other, 'bench-coordinator')]) {
      const impostor = createTlsServer({
        ...(await pairing(identity)),
        requestCert: true,
        rejectUnauthorized: false,
      })
      const received: Buffer[] = []
      impostor.on('secureConnection', (socket: TLSSocket) => {
        socket.on('data', (data: Buffer) => received.push(data))
        socket.on('error', () => socket.destroy())
        // It tries a command anyway.
        void new Frames(socket)
          .send({
            credential_command: {
              provider: 'claude',
              action: 'save',
              revision: impostorRevision,
              token,
            },
          })
          .catch(() => {})
      })
      impostor.on('tlsClientError', () => {})
      impostor.listen(0, '127.0.0.1')
      await once(impostor, 'listening')
      testCleanup(t).after(() => impostor.close())
      const address = impostor.address()
      assert.ok(address && typeof address === 'object')
      const relayed = await relay(t, socketPath, address.port)
      await relayed.closed
      assert.deepEqual(received, [], 'the guest answered an impostor')
    }
    assert.strictEqual(await store.token(), undefined)
  })

  test('a current offer between outdated offers does not repeat the route warning', async (t) => {
    const root = await scratch(t, 'cmd-warning-')
    const { port, log } = await coordinator(t, root)
    async function outdatedOffer() {
      const socket = connectNet(port, '127.0.0.1')
      testCleanup(t).after(() => socket.destroy())
      socket.write('bench-lane/1 claude plain\n')
      await once(socket, 'close')
    }
    await outdatedOffer()
    await laneOffer(t, port, 'claude')
    await outdatedOffer()
    const warnings = log.records.filter((record) => record.event === 'vm_lane_outdated')
    assert.strictEqual(warnings.length, 1)
  })

  test('an older or missing guest refuses the change, which changes nothing', async (t) => {
    const root = await scratch(t, 'cmd-older-')
    const { bridge, port } = await coordinator(t, root)
    const command = { provider: 'codex' as const, action: 'start' as const }
    const claudeList = {
      provider: 'claude' as const,
      action: 'list' as const,
      kind: 'token' as const,
    }

    assert.deepEqual(await bridge.credentialCommand(command, 2000), {
      provider: 'codex',
      outcome: 'vm_unreachable',
    })
    // An older image's command connection greets with an earlier version: it is refused, and
    // the guest reads as outdated even with nothing else connected.
    for (const protocol of ['bench-credential-command/1', 'bench-credential-command/2']) {
      const older = await commandPeer(t, root, port, protocol, 'codex')
      await once(older, 'close')
      assert.deepEqual(await bridge.credentialCommand(command, 2000), {
        provider: 'codex',
        outcome: 'guest_outdated',
      })
    }
    // Only that provider: Claude's service isn't known to be outdated. A version 1 greeting with
    // no valid provider marks nothing.
    const unnamed = await commandPeer(t, root, port, 'bench-credential-command/1', 'other')
    await once(unnamed, 'close')
    assert.deepEqual(await bridge.credentialCommand(claudeList, 2000), {
      provider: 'claude',
      outcome: 'vm_unreachable',
    })
    // A turn relay's lane decides nothing, either way.
    await laneOffer(t, port, 'codex')
    assert.strictEqual((await bridge.credentialCommand(command, 2000)).outcome, 'guest_outdated')
    await laneOffer(t, port, 'claude')
    assert.deepEqual(await bridge.credentialCommand(claudeList, 2000), {
      provider: 'claude',
      outcome: 'vm_unreachable',
    })

    // An admitted peer proves reachability only while connected.
    await commandPeer(t, root, port, COMMAND_PROTOCOL, 'codex')
    await waitFor(async () => {
      return (await bridge.credentialCommand(claudeList, 2000)).outcome === 'service_unavailable'
    }, 'an admitted Codex peer')
    await waitFor(async () => {
      const answer = await bridge.credentialCommand(command, 2000)
      return answer.outcome === 'lost'
    }, 'the current command connection')
    assert.deepEqual(await bridge.credentialCommand(command, 2000), {
      provider: 'codex',
      outcome: 'vm_unreachable',
    })
  })

  test('a second command while one runs is refused busy, and nothing is queued', async (t) => {
    const root = await scratch(t, 'cmd-busy-')
    const { bridge, port } = await coordinator(t, root)
    const { store } = await claudeStore(t, root)
    const runs: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const run: CommandRunner = async (command) => {
      runs.push(command.action)
      await held
      return store.runner(command)
    }
    const socketPath = await commandService(t, root, 'claude', run)
    await relay(t, socketPath, port)

    const first = bridge.credentialCommand({ provider: 'claude', action: 'read' }, 5000)
    await waitFor(() => runs.length === 1, 'the first command')
    const second = await bridge.credentialCommand(
      { provider: 'claude', action: 'remove', revision: await store.revision() },
      5000,
    )
    assert.deepEqual(second, { provider: 'claude', outcome: 'busy' })
    release()
    assert.strictEqual((await first).outcome, 'read')
    await delay(100)
    assert.deepEqual(runs, ['read'])
  })

  test('a command past its deadline is dropped, and the change the guest commits stays', async (t) => {
    const root = await scratch(t, 'cmd-late-')
    const { bridge, port } = await coordinator(t, root)
    const { store } = await claudeStore(t, root)
    let finished = false
    const run: CommandRunner = async (command) => {
      await delay(400)
      const answer = await store.runner(command)
      finished = true
      return answer
    }
    const socketPath = await commandService(t, root, 'claude', run)
    await relay(t, socketPath, port)
    const revision = await store.revision()

    const late = await bridge.credentialCommand(
      { provider: 'claude', action: 'save', revision, token },
      150,
    )
    assert.deepEqual(late, { provider: 'claude', outcome: 'timeout' })
    // The guest's work was not cancelled: it saves, and a following read shows the new revision.
    await waitFor(() => finished, 'the guest to finish')
    assert.strictEqual(await store.token(), token)
    assert.notStrictEqual(await store.revision(), revision)
  })

  test('paired Codex rechecks use the named account and respect the refresh interval', async (t) => {
    const root = await scratch(t, 'cmd-recheck-')
    const { bridge, port } = await coordinator(t, root)
    const store = new VersionStore(join(root, 'codex-versions', 'signin'))
    const version_id = await store.create(
      async (home) => writeFile(join(home, 'auth.json'), 'fixture'),
      {
        checked: 'provider',
        modelCount: null,
        contentHash: 'fixture',
      },
    )
    const homes: string[] = []
    let now = 0
    useClock(t, { ...systemClock, now: () => now })
    const account = new CodexAccount(
      store,
      (home) => {
        homes.push(home)
        return fakeCodexRpc().rpc()
      },
      { status: { minRefreshIntervalMs: 1000 } },
    )
    const socketPath = await commandService(
      t,
      root,
      'codex',
      codexCommandRunner({ account, store }),
    )
    await relay(t, socketPath, port)
    const check = (id: string) =>
      bridge.credentialCommand(
        { provider: 'codex', action: 'recheck', kind: 'signin', version_id: id },
        5000,
      )
    const expected = {
      provider: 'codex' as const,
      outcome: 'rechecked' as const,
      version_id,
      result: 'checking' as const,
    }
    assert.deepEqual(await check(version_id), expected)
    await waitFor(
      async () => (await account.readStatus(false, undefined, version_id)).state === 'signed_out',
      'account read',
    )
    assert.deepEqual(await check(version_id), expected)
    assert.deepEqual(homes, [store.path(version_id)])
    now = 1001
    assert.deepEqual(await check(version_id), expected)
    assert.deepEqual(homes, [store.path(version_id), store.path(version_id)])
    const missing = 'a'.repeat(32)
    assert.deepEqual(await check(missing), { ...expected, version_id: missing, result: 'missing' })
    assert.strictEqual((await store.list()).default, null)
  })

  test('a Codex start answers the device code, and a cancel ends that sign-in', async (t) => {
    const root = await scratch(t, 'cmd-codex-')
    const { bridge, port } = await coordinator(t, root)
    const { calls, rpc } = fakeCodexRpc()
    const store = new VersionStore(join(root, 'codex-versions', 'signin'))
    const account = new CodexAccount(store, rpc)
    const socketPath = await commandService(
      t,
      root,
      'codex',
      codexCommandRunner({ account, store }),
    )
    await relay(t, socketPath, port)

    const started = await bridge.credentialCommand({ provider: 'codex', action: 'start' }, 5000)
    assert.deepEqual(started, {
      provider: 'codex',
      outcome: 'pending',
      login_id: loginId,
      verification_url: device.verificationUrl,
      user_code: device.userCode,
    })
    const cancelled = await bridge.credentialCommand(
      { provider: 'codex', action: 'cancel', login_id: loginId },
      5000,
    )
    assert.deepEqual(cancelled, {
      provider: 'codex',
      outcome: 'disconnected',
      default: defaultOf(await store.list()),
    })
    assert.ok(calls.includes('account/login/cancel'))
  })

  for (const action of ['start', 'disconnect'] as const) {
    test(`a Codex ${action} that finds an expired attempt only cleans it up, and says so`, async (t) => {
      const root = await scratch(t, 'cmd-expired-')
      const { bridge, port } = await coordinator(t, root)
      const { calls, rpc } = fakeCodexRpc()
      const store = new VersionStore(join(root, 'codex-versions', 'signin'))
      const account = new CodexAccount(store, rpc)
      const socketPath = await commandService(
        t,
        root,
        'codex',
        codexCommandRunner({ account, store }),
      )
      await relay(t, socketPath, port)
      assert.strictEqual((await account.action('start'))?.state, 'pending')
      const realNow = Date.now
      // Past the 15 minute expiry, before the cleanup timer runs.
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 16 * 60_000)

      const answer = await bridge.credentialCommand({ provider: 'codex', action }, 5000)
      assert.deepEqual(answer, { provider: 'codex', outcome: 'expired' })
      assert.strictEqual(calls.filter((call) => call === 'account/login/start').length, 1)
      assert.ok(!calls.includes('account/logout'))
    })
  }

  describe('a version command accepts only a reply naming the requested version', () => {
    for (const provider of ['claude', 'codex'] as const) {
      for (const action of ['recheck', 'status', 'delete'] as const) {
        for (const matching of [false, true]) {
          test(provider + ' ' + action + ' matching=' + matching, async (t) => {
            const root = await scratch(t, 'cmd-version-')
            const { bridge, port } = await coordinator(t, root)
            const version_id = '1'.repeat(32)
            const replyVersion = matching ? version_id : '2'.repeat(32)
            const answer =
              action === 'delete'
                ? {
                    provider,
                    kind: 'key' as const,
                    outcome: 'deleted' as const,
                    version_id: replyVersion,
                  }
                : {
                    provider,
                    kind: 'key' as const,
                    outcome: 'checked' as const,
                    version_id: replyVersion,
                    result: 'accepted' as const,
                    checked_at: new Date().toISOString(),
                    saved_at: new Date().toISOString(),
                  }
            const socketPath = await commandService(t, root, provider, async () => answer)
            await relay(t, socketPath, port)
            const owner_id = '11111111-1111-4111-8111-111111111111'
            const base = { provider, kind: 'key' as const, version_id }
            const command =
              action === 'delete' ? { ...base, action, owner_id } : { ...base, action }
            const actual = await bridge.credentialCommand(command, 5000)
            assert.deepEqual(actual, matching ? answer : { provider, outcome: 'lost' })
          })
        }
      }
    }
  })

  describe('key commands reject replies for another kind or operation and retain service failures', () => {
    for (const provider of ['claude', 'codex'] as const) {
      const version_id = '1'.repeat(32)
      const base = { provider, kind: 'key' as const }
      const owner_id = '11111111-1111-4111-8111-111111111111'
      const commands: KeyCommand[] = [
        {
          ...base,
          action: 'check',
          key: provider === 'claude' ? 'sk-ant-api03-fixture-key' : 'sk-fixture-key',
          owner_id,
        },
        { ...base, action: 'list' },
        { ...base, action: 'recheck', version_id },
        { ...base, action: 'status', version_id },
        { ...base, action: 'delete', version_id, owner_id },
      ]
      for (const command of commands) {
        for (const variant of ['kind', 'operation', 'busy', 'unavailable'] as const) {
          test(provider + ' ' + command.action + ' ' + variant, async (t) => {
            const root = await scratch(t, 'cmd-operation-')
            const { bridge, port } = await coordinator(t, root)
            const answer: GuestCommandAnswer =
              variant === 'busy' || variant === 'unavailable'
                ? { provider, outcome: variant }
                : variant === 'kind'
                  ? provider === 'codex'
                    ? { provider, outcome: 'deleted', version_id }
                    : { provider, outcome: 'deleted', version_id }
                  : command.action === 'delete'
                    ? {
                        ...base,
                        outcome: 'checked',
                        version_id,
                        result: 'missing',
                        checked_at: null,
                        saved_at: null,
                      }
                    : { ...base, outcome: 'deleted', version_id }
            const socketPath = await commandService(t, root, provider, async () => answer)
            await relay(t, socketPath, port)
            const actual = await bridge.credentialCommand(command, 5000)
            assert.deepEqual(
              actual,
              variant === 'busy' || variant === 'unavailable'
                ? answer
                : { provider, outcome: 'lost' },
            )
          })
        }
      }
    }
  })

  test('an answer lost after the command was sent is not a refusal before sending', async (t) => {
    const root = await scratch(t, 'cmd-lost-')
    const { bridge, port } = await coordinator(t, root)
    // A guest command connection that takes the command, then drops without answering.
    const socket = connectTls({
      ...(await pairing(join(root, 'bench-guest'))),
      port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    testCleanup(t).after(() => socket.destroy())
    socket.on('error', () => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({ ready: COMMAND_PROTOCOL, provider: 'claude' })
    const received = frames.read(COMMAND_FRAME_LIMIT).then(() => socket.destroy())

    const answer = await bridge.credentialCommand(
      { provider: 'claude', action: 'remove', revision: '20000000-0000-4000-8000-000000000001' },
      5000,
    )
    await received
    assert.deepEqual(answer, { provider: 'claude', outcome: 'lost' })
  })

  test("every legacy revision passes the app's Id contract, and each store state has its own", () => {
    const id = new RegExp(Id.pattern ?? assert.fail('Id has no pattern'))
    const seen = new Set<string>()
    for (let generation = 0; generation < 4096; generation += 1) {
      const revision = legacyRevision({ epoch: 'e'.repeat(32), generation, default: null })
      assert.match(revision, id, `generation ${generation}`)
      seen.add(revision)
    }
    assert.strictEqual(seen.size, 4096)
    const state = { epoch: 'a'.repeat(32), generation: 7, default: null }
    assert.strictEqual(legacyRevision(state), legacyRevision({ ...state }))
  })
})
