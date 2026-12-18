import { captureLogs } from '#test/support/logs.ts'
import { systemClock } from '#/time/clock.ts'
import { manualClock, useSystemClock, useClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { connect as connectNet, type Socket } from 'node:net'
import { connect as connectTls, createServer as createTlsServer, type TLSSocket } from 'node:tls'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge, type BridgeProviderStatuses } from '#/agents/shared-vm/coordinator.ts'
import { CodexAccount, type AccountRpc } from './credentials/codex-login.ts'
import { VersionStore } from './credentials/credential-versions.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { MAX_SESSION_SLOTS } from '#/agents/session/slots.service.ts'
import {
  credentialStore,
  readClaudeStatus,
  readClaudeToken,
} from './credentials/claude-credential.ts'
import { claudeStatusReader, codexStatusReader } from './credentials/credential-status.ts'
import {
  LEGACY_STATUS_PROTOCOLS,
  STATUS_PROTOCOL,
  serveProviderStatus,
  type StatusReader,
} from '#/agents/shared-vm/provider-status.ts'

useSystemClock()

describe('shared-vm-provider-status', () => {
  const loginId = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const owner = '11111111-1111-4111-8111-111111111111'
  const device = {
    type: 'chatgptDeviceCode',
    loginId,
    verificationUrl: 'https://auth.openai.com/codex/device',
    userCode: 'ABCD-1234',
  }
  const token = 'sk-ant-oat01-provider-status-sentinel'
  const EPOCH = '5e'.repeat(16)
  /** What a version 2 answer says besides its state, for a kind with no version and no default. */
  const noVersion = { version_id: null, default: { version_id: null, epoch: EPOCH, generation: 0 } }

  /** The pre-`credential_meta` guest image's store code, kept to test upgrade and rollback. */
  function olderImageStore(directory: string) {
    const db = new DatabaseSync(join(directory, 'claude.sqlite'))
    db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS credential (
      id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL, token TEXT
    );`)
    db.prepare('INSERT OR IGNORE INTO credential VALUES (1, ?, NULL)').run(randomUUID())
    return {
      revision: () =>
        String(db.prepare('SELECT revision FROM credential WHERE id=1').get()!.revision),
      change: (revision: string, value: string | null) =>
        db
          .prepare('UPDATE credential SET revision=?, token=? WHERE id=1 AND revision=?')
          .run(randomUUID(), value, revision).changes === 1,
      close: () => db.close(),
    }
  }

  async function scratch(t: TestHooks, prefix: string) {
    const root = await mkdtemp(join(tmpdir(), prefix))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return root
  }

  /** The guest's Codex sign-in versions, under `root`. */
  function signins(root: string) {
    return new VersionStore(join(root, 'codex-versions', 'signin'))
  }

  /** A signed-in account: a new sign-in version, made the default. */
  async function signIn(store: VersionStore) {
    const versionId = await store.create(async (home) => writeFile(join(home, 'auth.json'), '{}'), {
      checked: 'provider',
      modelCount: null,
      contentHash: randomUUID(),
    })
    await store.setDefault(versionId)
    return versionId
  }

  /** A paired coordinator bridge, as the session worker runs it. */
  async function coordinator(t: TestHooks, root: string, timing?: StatusTiming) {
    await pairedCertificates(root)
    const port = await freePort()
    const bridge = await startSessionBridge(
      join(root, 'bench-coordinator'),
      port,
      undefined,
      timing,
    )
    testCleanup(t).after(() => bridge.close())
    return { bridge, port }
  }

  type StatusTiming = Parameters<typeof startSessionBridge>[3]

  /** The relay's byte pump: the status socket's bytes to the coordinator's listener and back. */
  async function relayStatus(t: TestHooks, socketPath: string, port: number) {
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
    return { guest, host, closed }
  }

  /** A credential process's status-only endpoint, in its own private socket directory. */
  async function statusService(
    t: TestHooks,
    root: string,
    provider: 'claude' | 'codex',
    read: StatusReader,
    deadlineMs?: number,
  ) {
    const socketPath = join(root, provider + '-status', 'status.sock')
    const server = await serveProviderStatus({
      provider,
      pairing: await pairing(join(root, 'bench-guest')),
      socketPath,
      read,
      deadlineMs,
    })
    testCleanup(t).after(() => new Promise<void>((resolve) => server.close(() => resolve())))
    return socketPath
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

  /** A turn relay's lane offer, as it waits between turns (`relay.mjs`, `LANE_OFFER`). */
  async function laneOffer(t: TestHooks, port: number, provider: 'claude' | 'codex') {
    const socket = connectNet(port, '127.0.0.1')
    testCleanup(t).after(() => socket.destroy())
    socket.on('error', () => socket.destroy())
    await once(socket, 'connect')
    socket.write(`bench-lane/2 ${provider} subscription plain\n`)
    return socket
  }

  /** A status peer that answers each read as `answer` says, for coordinator-only checks. */
  async function fakeStatusPeer(
    t: TestHooks,
    root: string,
    port: number,
    provider: string,
    answer: (request: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>,
  ) {
    const socket = connectTls({
      ...(await pairing(join(root, 'bench-guest'))),
      port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    testCleanup(t).after(() => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({ ready: STATUS_PROTOCOL, provider })
    const closed = once(socket, 'close')
    void (async () => {
      for (;;) {
        const reply = await answer(await frames.read())
        if (reply) {
          await frames.send(reply)
        }
      }
    })().catch(() => socket.destroy())
    return { socket, closed }
  }

  /** A status connection from an older image, which greets with an earlier version. */
  async function legacyStatusPeer(
    t: TestHooks,
    root: string,
    port: number,
    provider: string,
    protocol: string = LEGACY_STATUS_PROTOCOLS[0],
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
    await new Frames(socket).send({ ready: protocol, provider })
    return socket
  }

  test('the Claude save time is shown only for the revision the newer image recorded it for', async (t) => {
    const directory = await scratch(t, 'claude-meta-')
    const savedAt = new Date('2026-11-23T22:00:00.000Z')
    useClock(t, { ...systemClock, wallNow: () => savedAt })

    // A token saved by an older image has no recorded time.
    const older = olderImageStore(directory)
    assert.strictEqual(older.change(older.revision(), token), true)
    older.close()
    const upgraded = credentialStore(directory)
    assert.deepEqual(readClaudeStatus(directory), {
      configured: true,
      revision: upgraded.status().revision,
      saved_at: null,
    })

    // The newer image records the time in the same transaction as the change.
    assert.strictEqual(upgraded.change(upgraded.status().revision, token + '-new'), true)
    const replaced = upgraded.status().revision
    assert.deepEqual(readClaudeStatus(directory), {
      configured: true,
      revision: replaced,
      saved_at: savedAt.toISOString(),
    })
    // A refused change records nothing.
    assert.strictEqual(upgraded.change('stale-revision', null), false)
    assert.strictEqual(readClaudeStatus(directory).saved_at, savedAt.toISOString())
    upgraded.close()

    // Rolled back, the older image opens the store and replaces the token.
    const rolledBack = olderImageStore(directory)
    assert.strictEqual(rolledBack.revision(), replaced)
    assert.strictEqual(rolledBack.change(replaced, token + '-older'), true)
    rolledBack.close()
    assert.strictEqual(readClaudeToken(directory), token + '-older')

    // Upgraded again, the time recorded for an earlier revision is not shown.
    useClock(t, { ...systemClock, wallNow: () => new Date('2026-11-24T01:00:00.000Z') })
    const reupgraded = credentialStore(directory)
    assert.strictEqual(reupgraded.status().configured, true)
    assert.strictEqual(readClaudeStatus(directory).saved_at, null)
    assert.strictEqual(readClaudeToken(directory), token + '-older')
    reupgraded.close()

    // A removal on the older image reads as not saved after the next upgrade.
    const removal = olderImageStore(directory)
    assert.strictEqual(removal.change(removal.revision(), null), true)
    removal.close()
    credentialStore(directory).close()
    assert.deepEqual(Object.keys(readClaudeStatus(directory)).sort(), [
      'configured',
      'revision',
      'saved_at',
    ])
    assert.strictEqual(readClaudeStatus(directory).configured, false)
    assert.strictEqual(readClaudeStatus(directory).saved_at, null)
  })

  test('a Claude status read is read-only and runs beside a turn reading the token', async (t) => {
    const directory = await scratch(t, 'claude-status-')
    const store = credentialStore(directory)
    testCleanup(t).after(() => store.close())
    assert.strictEqual(readClaudeStatus(directory).configured, false)
    assert.strictEqual(store.change(store.status().revision, token), true)
    // A turn holds its own read-only connection while the status is read.
    const turn = new DatabaseSync(join(directory, 'claude.sqlite'), { readOnly: true })
    testCleanup(t).after(() => turn.close())
    turn.exec('BEGIN')
    assert.strictEqual(turn.prepare('SELECT token FROM credential WHERE id=1').get()!.token, token)
    const before = store.status().revision
    const status = readClaudeStatus(directory)
    turn.exec('COMMIT')
    assert.strictEqual(status.configured, true)
    assert.strictEqual(store.status().revision, before)
    assert.ok(!JSON.stringify(status).includes(token))
  })

  /**
   * A fake account RPC whose account reads wait until the test releases them. `events` records
   * when a process that read the account is closed and when a device login starts.
   */
  function heldAccountRpc() {
    const held = {
      starts: 0,
      checkCloses: 0,
      events: [] as string[],
      connected: true,
      releases: [] as (() => void)[],
      release() {
        for (const release of held.releases.splice(0)) {
          release()
        }
      },
      factory: (): AccountRpc => {
        let readsAccount = false
        return {
          initialize: async () => {},
          close: async () => {
            if (readsAccount) {
              held.checkCloses++
              held.events.push('check-closed')
            }
          },
          connected: () => {
            readsAccount = true
            held.starts++
            return new Promise<boolean>((resolve) => {
              held.releases.push(() => resolve(held.connected))
            })
          },
          request: async (method: string) => {
            if (method === 'account/login/start') {
              held.events.push('login-start')
            }
            return device
          },
        }
      },
    }
    return held
  }

  /** Reads until no check is running, without asking for another one. */
  async function checked(account: CodexAccount) {
    let status = await account.readStatus()
    await waitFor(
      async () => {
        status = await account.readStatus()
        const running = status.state === 'checking' || ('refreshing' in status && status.refreshing)
        return !running
      },
      'the Codex check',
      10_000,
    )
    return status
  }

  test('a Codex status read never cancels, completes or changes a sign-in', async (t) => {
    const store = signins(await scratch(t, 'codex-status-read-'))
    const time = manualClock(1_000, 1_767_225_600_000)
    useClock(t, time.clock)
    const methods: string[] = []
    const homes: string[] = []
    let connected = false
    const rpc = {
      completion: undefined as Record<string, unknown> | undefined,
      initialize: async () => {},
      close: async () => {},
      connected: async () => {
        methods.push('account/read')
        return connected
      },
      request: async (method: string) => {
        methods.push(method)
        return device
      },
    }
    const account = new CodexAccount(store, (home) => {
      homes.push(home)
      return rpc
    })
    const now = { state: 'signed_out' as const, ageMs: 0, refreshing: false }

    // Signed out, before any sign-in or turn: no account to check, so no account process.
    assert.deepEqual(await account.readStatus(), now)
    assert.strictEqual(methods.length, 0)

    // A sign-in pending, before any turn: nothing is in use, and no RPC reads the pending login.
    await account.action('start_sign_in_hold', undefined, owner)
    methods.length = 0
    assert.deepEqual(await account.readStatus(true), now)
    assert.strictEqual(methods.length, 0)

    // Expired by wall time without advancing the poll timer: still untouched by a read.
    time.stepWall(16 * 60_000)
    rpc.completion = { loginId, success: true }
    connected = true
    assert.deepEqual(await account.readStatus(), now)
    assert.strictEqual(methods.length, 0)
    const staging = (await readdir(store.directory)).filter((name) => name.startsWith('.incoming-'))
    assert.strictEqual(staging.length, 1)
    assert.deepEqual((await store.list()).versions, [])
    await account.action('cancel_sign_in_hold', loginId, owner)
    assert.ok(methods.includes('account/login/cancel'))

    // Signed in: one account read without a refresh, in the default version's home.
    const version = await signIn(store)
    methods.length = 0
    homes.length = 0
    const status = await checked(account)
    assert.ok(status.state === 'signed_in' && !status.refreshing)
    assert.deepEqual(methods, ['account/read'])
    assert.deepEqual(homes, [store.path(version)])
  })

  test('reads arriving together share one Codex check, and a stale result is kept while it is redone', async (t) => {
    const store = signins(await scratch(t, 'codex-status-shared-'))
    await signIn(store)
    const held = heldAccountRpc()
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const account = new CodexAccount(store, held.factory, {
      status: { freshMs: 200, minRefreshIntervalMs: 0 },
    })

    // The first reads have no result yet: they say so at once, and start one check between them.
    const first = await Promise.all([1, 2, 3, 4, 5].map(() => account.readStatus()))
    assert.deepEqual(new Set(first.map((status) => status.state)), new Set(['checking']))
    await waitFor(() => held.releases.length === 1, 'the first check')
    assert.strictEqual(held.starts, 1)
    held.release()
    assert.deepEqual(await checked(account), { state: 'signed_in', ageMs: 0, refreshing: false })

    // Still fresh: answered from the last check, with no new one.
    clock = 150
    assert.deepEqual(await account.readStatus(), {
      state: 'signed_in',
      ageMs: 150,
      refreshing: false,
    })
    assert.strictEqual(held.starts, 1)

    // Stale: still answered from the last check, with its age, while one new check runs.
    clock = 250
    const stale = await Promise.all([1, 2, 3].map(() => account.readStatus()))
    const kept = { state: 'signed_in' as const, ageMs: 250, refreshing: true }
    assert.deepEqual(stale, [kept, kept, kept])
    await waitFor(() => held.releases.length === 1, 'the second check')
    assert.strictEqual(held.starts, 2)
    held.connected = false
    held.release()
    assert.deepEqual(await checked(account), { state: 'signed_out', ageMs: 0, refreshing: false })
    assert.strictEqual(held.starts, 2)
  })

  test('a stale Codex result whose check keeps failing is checked again only at the interval', async (t) => {
    const store = signins(await scratch(t, 'codex-status-failing-'))
    await signIn(store)
    let starts = 0
    let failing = false
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const log = captureLogs(t)
    const account = new CodexAccount(
      store,
      () => {
        starts++
        return {
          initialize: async () => {},
          close: async () => {},
          connected: async () => {
            if (failing) {
              throw new Error('codex_account_unavailable')
            }
            return true
          },
          request: async () => device,
        }
      },
      { status: { freshMs: 0, minRefreshIntervalMs: 300 } },
    )
    assert.strictEqual((await checked(account)).state, 'signed_in')
    failing = true
    clock = 300
    // Always stale: the first read past the interval starts one check, which fails and keeps
    // the result.
    await account.readStatus()
    assert.strictEqual(starts, 2)
    assert.deepEqual(await checked(account), { state: 'signed_in', ageMs: 300, refreshing: false })
    clock = 599
    for (let i = 0; i < 10; i++) {
      await account.readStatus(true)
    }
    assert.strictEqual(starts, 2)
    clock = 600
    await account.readStatus()
    assert.strictEqual(starts, 3)
    // Failing checks are kept once, with the account's error, and a good check ends the run.
    failing = false
    clock = 900
    assert.strictEqual((await checked(account)).state, 'signed_in')
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['codex_account_check_retrying', 'codex_account_check_recovered'],
    )
    assert.containSubset(log.records[0], {
      error: { cause: { message: 'codex_account_unavailable' } },
    })
  })

  test('Check again starts a fresh Codex check, at most once per interval, and answers at once', async (t) => {
    const store = signins(await scratch(t, 'codex-status-forced-'))
    await signIn(store)
    const held = heldAccountRpc()
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const account = new CodexAccount(store, held.factory, {
      status: { minRefreshIntervalMs: 300 },
    })
    void account.readStatus()
    await waitFor(() => held.releases.length === 1, 'the first check')
    held.release()
    await checked(account)

    // Within the interval of the last check's start, Check again starts nothing.
    clock = 299
    assert.deepEqual(await account.readStatus(true), {
      state: 'signed_in',
      ageMs: 299,
      refreshing: false,
    })
    assert.strictEqual(held.starts, 1)

    // After it, one forced check starts; the answer is still the last result, marked refreshing.
    clock = 320
    const forced = await Promise.all([account.readStatus(true), account.readStatus(true)])
    const kept = { state: 'signed_in' as const, ageMs: 320, refreshing: true }
    assert.deepEqual(forced, [kept, kept])
    await waitFor(() => held.releases.length === 1, 'the forced check')
    assert.strictEqual(held.starts, 2)
    held.release()
    assert.deepEqual(await checked(account), { state: 'signed_in', ageMs: 0, refreshing: false })
    assert.strictEqual(held.starts, 2)
  })

  test('a sign-in change forgets the last Codex check, and stops a check rather than wait for it', async (t) => {
    const store = signins(await scratch(t, 'codex-status-change-'))
    await signIn(store)
    const held = heldAccountRpc()
    const account = new CodexAccount(store, held.factory, { status: { refreshTimeoutMs: 60_000 } })
    void account.readStatus()
    await waitFor(() => held.releases.length === 1, 'the first check')
    held.release()
    assert.strictEqual((await checked(account)).state, 'signed_in')

    // After a sign-in change, the next read checks again instead of reusing signed in.
    const cancel = () => account.action('cancel_sign_in_hold', loginId, owner)
    assert.deepEqual(await cancel(), { state: 'expired' })
    assert.deepEqual(await account.readStatus(), { state: 'checking' })
    await waitFor(() => held.releases.length === 1, 'the check after the change')

    // A sign-in started while that check hangs stops it at once: its process is closed before
    // the login starts, and its result is never reported.
    const closes = held.checkCloses
    held.events.length = 0
    const started = Date.now()
    assert.strictEqual(
      (await account.action('start_sign_in_hold', undefined, owner)).state,
      'pending',
    )
    assert.ok(Date.now() - started < 1000)
    assert.strictEqual(held.checkCloses, closes + 1)
    assert.deepEqual(held.events.slice(0, 2), ['check-closed', 'login-start'])
    held.release()
    assert.deepEqual(await cancel(), { state: 'disconnected' })
    assert.deepEqual(await account.readStatus(), { state: 'checking' })
    await waitFor(() => held.releases.length === 1, 'the check after the cancel')
    held.release()
    assert.strictEqual((await checked(account)).state, 'signed_in')
  })

  test('a Codex check whose process is not confirmed gone starts no other, and blocks no action', async (t) => {
    const store = signins(await scratch(t, 'codex-status-reap-'))
    await signIn(store)
    let starts = 0
    const account = new CodexAccount(
      store,
      (): AccountRpc => {
        // A check reads the account and never answers; a sign-in action reads no account.
        let readsAccount = false
        return {
          initialize: async () => {},
          close: async () => {
            if (readsAccount) {
              throw new ResearchReapPendingError()
            }
          },
          connected: () => {
            readsAccount = true
            starts++
            return new Promise<boolean>(() => {})
          },
          request: async () => device,
        }
      },
      { status: { refreshTimeoutMs: 50, minRefreshIntervalMs: 0, freshMs: 0 } },
    )
    assert.deepEqual(await account.readStatus(), { state: 'checking' })
    // Timed out, but `timeout` would say the process is gone.
    assert.deepEqual(await checked(account), { state: 'unavailable' })
    assert.deepEqual(await account.readStatus(true), { state: 'unavailable' })
    assert.strictEqual(starts, 1)
    // A sign-in action still runs.
    assert.deepEqual(await account.action('cancel_sign_in_hold', loginId, owner), {
      state: 'expired',
    })
    assert.deepEqual(await account.readStatus(true), { state: 'unavailable' })
    assert.strictEqual(starts, 1)
  })

  test('a Codex status read is busy during a sign-in change, and never refuses one', async (t) => {
    const store = signins(await scratch(t, 'codex-status-busy-'))
    await signIn(store)
    let releaseAction: (() => void) | undefined
    let opened = 0
    const account = new CodexAccount(store, () => {
      // The sign-in's first process waits until the test lets it go.
      const first = ++opened === 1
      return {
        initialize: async () => {
          if (first) {
            await new Promise<void>((resolve) => (releaseAction = resolve))
          }
        },
        close: async () => {},
        connected: async () => true,
        request: async () => device,
      }
    })

    const starting = account.action('start_sign_in_hold', undefined, owner)
    await waitFor(() => releaseAction !== undefined, 'the sign-in to start')
    assert.deepEqual(await account.readStatus(true), { state: 'busy' })
    releaseAction!()
    assert.strictEqual((await starting).state, 'pending')
    await account.action('cancel_sign_in_hold', loginId, owner)
  })

  test('a request that has ended starts no Codex check', async (t) => {
    const store = signins(await scratch(t, 'codex-status-ended-'))
    await signIn(store)
    let starts = 0
    const account = new CodexAccount(store, () => {
      starts++
      return {
        initialize: async () => {},
        close: async () => {},
        connected: async () => true,
        request: async () => device,
      }
    })
    assert.deepEqual(await account.readStatus(true, AbortSignal.abort()), { state: 'checking' })
    assert.strictEqual(starts, 0)
  })

  test('a stale Codex result whose Check again fails ends its refresh, and is not checked again on every read', async (t) => {
    const store = signins(await scratch(t, 'codex-status-forced-fails-'))
    await signIn(store)
    let starts = 0
    let failing = false
    let failCheck: (() => void) | undefined
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const account = new CodexAccount(
      store,
      () => {
        starts++
        return {
          initialize: async () => {},
          close: async () => {},
          connected: () => {
            if (!failing) {
              return Promise.resolve(true)
            }
            return new Promise<boolean>((_resolve, reject) => {
              failCheck = () => reject(new Error('codex_account_unavailable'))
            })
          },
          request: async () => device,
        }
      },
      { status: { freshMs: 1000, minRefreshIntervalMs: 300 } },
    )
    assert.strictEqual((await checked(account)).state, 'signed_in')
    failing = true
    clock = 1000
    const forced = await account.readStatus(true)
    assert.ok(forced.state === 'signed_in' && forced.refreshing)
    await waitFor(() => failCheck !== undefined, 'the forced check')
    // The check started at 1000 and fails at 1500, which ends the refresh; the result stays.
    clock = 1500
    failCheck!()
    assert.deepEqual(await checked(account), { state: 'signed_in', ageMs: 1500, refreshing: false })
    assert.strictEqual(starts, 2)
    // Stale by the check's start, fresh by its end: plain reads start none.
    clock = 2100
    assert.deepEqual(await account.readStatus(), {
      state: 'signed_in',
      ageMs: 2100,
      refreshing: false,
    })
    assert.strictEqual(starts, 2)
    // Check again still can, past the interval.
    await account.readStatus(true)
    assert.strictEqual(starts, 3)
  })

  test('a Check again after a failed first Codex check reads checking until its result', async (t) => {
    const store = signins(await scratch(t, 'codex-status-retry-'))
    await signIn(store)
    let failing = true
    let finish: (() => void) | undefined
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const account = new CodexAccount(
      store,
      () => ({
        initialize: async () => {},
        close: async () => {},
        connected: () => {
          if (failing) {
            return Promise.reject(new Error('codex_account_unavailable'))
          }
          return new Promise<boolean>((resolve) => (finish = () => resolve(true)))
        },
        request: async () => device,
      }),
      { status: { minRefreshIntervalMs: 300 } },
    )
    assert.deepEqual(await checked(account), { state: 'unavailable' })
    failing = false
    clock = 300
    assert.deepEqual(await account.readStatus(true), { state: 'checking' })
    await waitFor(() => finish !== undefined, 'the retry')
    assert.deepEqual(await account.readStatus(), { state: 'checking' })
    finish!()
    assert.strictEqual((await checked(account)).state, 'signed_in')
  })

  // A stand-in for the Codex app-server, so the real account RPC runs: every request is logged,
  // and `account/read` can be made to hang.
  const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require('node:fs')
// The account process gets a fixed environment: its log and hang switch sit beside its home.
const log = (line) => appendFileSync(process.env.CODEX_HOME + '/../fake.log', line + '\\n')
const hang = existsSync(process.env.CODEX_HOME + '/../hang')
const refuse = existsSync(process.env.CODEX_HOME + '/../refuse')
log('started ' + process.pid)
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    if (message.method) {
      log(message.method + ' ' + JSON.stringify(message.params ?? null))
    }
    if (message.method === 'initialize') {
      process.stdout.write(JSON.stringify({ id: message.id, result: { userAgent: 'bench_intake/0.166.0' } }) + '\\n')
    }
    if (message.method === 'account/read' && refuse) {
      process.stdout.write(JSON.stringify({ id: message.id, error: { code: -32603, message: 'account store locked' } }) + '\\n')
    }
    if (message.method === 'account/read' && !hang && !refuse) {
      process.stdout.write(JSON.stringify({ id: message.id, result: { account: { type: 'chatgpt', email: 'operator@example.com', planType: 'plus' } } }) + '\\n')
    }
  }
})
`

  /** Puts the fake `codex` on PATH for this test; `codexText` may replace the app-server. */
  async function fakeCodexBin(t: TestHooks, root: string, codexText = FAKE_CODEX) {
    const bin = join(root, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), codexText)
    await chmod(join(bin, 'codex'), 0o755)
    const savedPath = process.env.PATH
    process.env.PATH = bin + ':' + process.env.PATH
    testCleanup(t).after(() => {
      process.env.PATH = savedPath
    })
  }

  async function pidsStarted(log: string) {
    const text = await readFile(log, 'utf8')
    return [...text.matchAll(/started (\d+)/g)].map((match) => Number(match[1]))
  }

  function gone(pid: number) {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
  }

  test('the real Codex account RPC reads without a refresh, and a check past its timeout is reaped', async (t) => {
    const root = await scratch(t, 'codex-status-rpc-')
    await fakeCodexBin(t, root)
    // The fake's log and hang switch sit beside the version's home, in the store's directory.
    const store = signins(root)
    await signIn(store)
    const state = store.directory
    const log = join(state, 'fake.log')
    await writeFile(log, '')
    // Long enough for the fake app-server to start under load.
    const account = new CodexAccount(store, undefined, {
      status: { refreshTimeoutMs: 3000, minRefreshIntervalMs: 0 },
    })
    const status = await checked(account)
    assert.strictEqual(status.state, 'signed_in')
    const lines = (await readFile(log, 'utf8')).trim().split('\n')
    assert.ok(lines.includes('account/read {"refreshToken":false}'))
    assert.deepEqual(
      lines.filter((line) => line.startsWith('account/') && !line.startsWith('account/read')),
      [],
    )
    assert.ok(!JSON.stringify(status).includes('operator@example.com'))

    // A forced check that hangs is stopped at its timeout, and its process is gone; the last
    // result stays, with the time it was checked.
    await writeFile(join(state, 'hang'), '')
    await writeFile(log, '')
    const forced = await account.readStatus(true)
    assert.ok(forced.state === 'signed_in' && forced.refreshing)
    await waitFor(async () => (await readFile(log, 'utf8')).includes('account/read'), 'the hang')
    const [pid] = await pidsStarted(log)
    await waitFor(() => gone(pid), 'the hanging check to be reaped', 10_000)
    const kept = await checked(account)
    assert.ok(kept.state === 'signed_in' && status.state === 'signed_in')
    assert.ok(kept.ageMs > status.ageMs)
  })

  test("the real Codex account RPC keeps the app-server's error reply in the check's record", async (t) => {
    const root = await scratch(t, 'codex-status-refused-')
    await fakeCodexBin(t, root)
    const store = signins(root)
    await signIn(store)
    await writeFile(join(store.directory, 'refuse'), '')
    const log = captureLogs(t)
    // A long interval, so the failed check isn't started again while the test waits.
    const account = new CodexAccount(store, undefined, {
      status: { refreshTimeoutMs: 3000, minRefreshIntervalMs: 60_000 },
    })
    await account.readStatus()
    await waitFor(() => log.records.length > 0, 'the failed check', 10_000)
    assert.containSubset(log.records, [
      {
        event: 'codex_account_check_retrying',
        error: {
          cause: {
            message: 'codex_account_unavailable',
            cause: {
              code: 'codex_rpc_error',
              context: {
                method: 'account/read',
                rpc_error: '{"code":-32603,"message":"account store locked"}',
              },
            },
          },
        },
      },
    ])
  })

  // The account process ignores SIGTERM, so stopping it needs the SIGKILL that follows.
  const STUBBORN_CODEX_LINE = "process.on('SIGTERM', () => {})"

  test('a first Codex check that times out reads as unknown, its stubborn process killed', async (t) => {
    const root = await scratch(t, 'codex-status-kill-')
    await fakeCodexBin(
      t,
      root,
      FAKE_CODEX.replace("let buffer = ''", STUBBORN_CODEX_LINE + "\nlet buffer = ''"),
    )
    const store = signins(root)
    await signIn(store)
    const state = store.directory
    await writeFile(join(state, 'hang'), '')
    const log = join(state, 'fake.log')
    await writeFile(log, '')
    const account = new CodexAccount(store, undefined, {
      status: { refreshTimeoutMs: 3000, minRefreshIntervalMs: 60_000 },
    })
    assert.deepEqual(await account.readStatus(), { state: 'checking' })
    assert.deepEqual(await checked(account), { state: 'timeout' })
    const pids = await pidsStarted(log)
    assert.strictEqual(pids.length, 1)
    assert.ok(gone(pids[0]))
    // A failed check is retried only after the interval, so repeated reads start nothing.
    assert.deepEqual(await account.readStatus(true), { state: 'timeout' })
    assert.strictEqual((await pidsStarted(log)).length, 1)
  })

  /**
   * The paired coordinator's side of one status connection, driven by the test, so a request can
   * name a version before the worker sends one. `close` ends it; the status service's own cleanup
   * waits for its connections, so a test closes the client before that runs.
   */
  async function pairedStatusClient(t: TestHooks, root: string, socketPath: string) {
    const server = createTlsServer({
      ...(await pairing(join(root, 'bench-coordinator'))),
      requestCert: true,
    })
    testCleanup(t).after(() => server.close())
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const accepted = once(server, 'secureConnection') as Promise<[TLSSocket]>
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const relayed = await relayStatus(t, socketPath, address.port)
    const [socket] = await accepted
    socket.on('error', () => socket.destroy())
    testCleanup(t).after(() => socket.destroy())
    const frames = new Frames(socket)
    assert.deepEqual(await frames.read(), { ready: STATUS_PROTOCOL, provider: 'claude' })
    return {
      closed: relayed.closed,
      close() {
        relayed.guest.destroy()
        socket.destroy()
      },
      async ask(request: Record<string, unknown>) {
        await frames.send(request)
        return (await frames.read()).provider_status
      },
    }
  }

  test('a Claude status answer is about the version asked for, or the default, and names both', async (t) => {
    const root = await scratch(t, 'status-claude-versions-')
    await pairedCertificates(root)
    let now = new Date('2026-12-01T01:00:00.000Z')
    useClock(t, { ...systemClock, wallNow: () => now })
    const tokens = new VersionStore(join(root, 'claude-versions', 'token'))
    const socketPath = await statusService(t, root, 'claude', claudeStatusReader(tokens))
    const client = await pairedStatusClient(t, root, socketPath)
    try {
      await claudeVersionAnswers(tokens, client, (date) => (now = date))
    } finally {
      client.close()
    }
  })

  async function claudeVersionAnswers(
    tokens: VersionStore,
    client: Awaited<ReturnType<typeof pairedStatusClient>>,
    setNow: (date: Date) => void,
  ) {
    // No version and no default: not saved, about no version.
    const empty = await tokens.list()
    assert.deepEqual(await client.ask({ status: true, within_ms: 1500 }), {
      provider: 'claude',
      state: 'not_saved',
      version_id: null,
      default: { version_id: null, epoch: empty.epoch, generation: 0 },
    })

    const first = await tokens.createSecret({ secret: token, checked: 'provider', modelCount: 3 })
    await tokens.setDefault(first)
    setNow(new Date('2026-12-02T02:00:00.000Z'))
    const second = await tokens.createSecret({
      secret: token + 'b',
      checked: 'provider',
      modelCount: 3,
    })
    const listed = await tokens.list()
    const fact = { version_id: first, epoch: listed.epoch, generation: 1 }

    // The default, saved when it was created.
    assert.deepEqual(await client.ask({ status: true, within_ms: 1500 }), {
      provider: 'claude',
      state: 'saved',
      saved_at: '2026-12-01T01:00:00.000Z',
      version_id: first,
      default: fact,
    })
    // Another version, asked for by its ID, beside the same default.
    assert.deepEqual(await client.ask({ status: true, within_ms: 1500, version_id: second }), {
      provider: 'claude',
      state: 'saved',
      saved_at: '2026-12-02T02:00:00.000Z',
      version_id: second,
      default: fact,
    })
    // A version that doesn't exist is not saved; nothing names it.
    const missing = 'a'.repeat(32)
    assert.deepEqual(await client.ask({ status: true, within_ms: 1500, version_id: missing }), {
      provider: 'claude',
      state: 'not_saved',
      version_id: null,
      default: fact,
    })
    // A read changes nothing in the store.
    assert.deepEqual(await tokens.list(), listed)
  }

  test('a status request with any other key, or a version that is not an ID, ends its connection', async (t) => {
    const root = await scratch(t, 'status-request-shape-')
    await pairedCertificates(root)
    const tokens = new VersionStore(join(root, 'claude-versions', 'token'))
    const socketPath = await statusService(t, root, 'claude', claudeStatusReader(tokens))
    const refused = [
      { status: true, within_ms: 1500, version_id: 'A'.repeat(32) },
      { status: true, within_ms: 1500, version_id: null },
      // The guest takes no request for a check with a status read: that is the recheck command's.
      { status: true, within_ms: 1500, refresh: true },
      { status: true, within_ms: 1500, generation: 1 },
    ]
    for (const request of refused) {
      const client = await pairedStatusClient(t, root, socketPath)
      try {
        // A good request first, so only the bad one can end the connection.
        const answer = (await client.ask({ status: true, within_ms: 1500 })) as {
          state: string
        }
        assert.strictEqual(answer.state, 'not_saved')
        await expect(client.ask(request), JSON.stringify(request)).rejects.toThrow()
        await client.closed
      } finally {
        client.close()
      }
    }
  })

  test('a Codex status answer names the version it is about and the default', async (t) => {
    const root = await scratch(t, 'status-codex-versions-')
    const store = signins(root)
    const account = new CodexAccount(store, () => ({
      initialize: async () => {},
      close: async () => {},
      connected: async () => true,
      request: async () => device,
    }))
    const read = codexStatusReader(account, store)
    const empty = await store.list()
    assert.deepEqual(await read(AbortSignal.timeout(5000)), {
      provider: 'codex',
      state: 'signed_out',
      age_ms: 0,
      refreshing: false,
      version_id: null,
      default: { version_id: null, epoch: empty.epoch, generation: 0 },
    })

    const version = await signIn(store)
    const fact = { version_id: version, epoch: empty.epoch, generation: 1 }
    assert.deepEqual(await read(AbortSignal.timeout(5000)), {
      provider: 'codex',
      state: 'checking',
      version_id: version,
      default: fact,
    })
    await waitFor(
      async () => (await read(AbortSignal.timeout(5000))).state === 'signed_in',
      'the check of the default',
    )
    const signedIn = await read(AbortSignal.timeout(5000))
    assert.ok(signedIn.state === 'signed_in')
    assert.strictEqual(signedIn.version_id, version)
    assert.deepEqual(signedIn.default, fact)

    // A version that doesn't exist is signed out and names no version, beside the same default.
    assert.deepEqual(await read(AbortSignal.timeout(5000), 'b'.repeat(32)), {
      provider: 'codex',
      state: 'signed_out',
      age_ms: 0,
      refreshing: false,
      version_id: null,
      default: fact,
    })
  })

  test('the status endpoint answers only the paired coordinator, with no secret', async (t) => {
    const root = await scratch(t, 'status-endpoint-')
    const { bridge, port } = await coordinator(t, root)
    useClock(t, { ...systemClock, wallNow: () => new Date('2026-11-23T22:00:00.000Z') })
    const tokens = new VersionStore(join(root, 'claude-versions', 'token'))
    const version = await tokens.createSecret({ secret: token, checked: 'provider', modelCount: 3 })
    await tokens.setDefault(version)
    const socketPath = await statusService(t, root, 'claude', claudeStatusReader(tokens))

    await relayStatus(t, socketPath, port)
    const status = await bridge.providerStatus()
    assert.ok(status.claude.state === 'saved')
    assert.deepEqual(status.claude, {
      state: 'saved',
      saved_at: '2026-11-23T22:00:00.000Z',
      checked_at: status.claude.checked_at,
    })
    assert.ok(!JSON.stringify(status).includes(token))
    // The connection is kept for the next read.
    assert.strictEqual((await bridge.providerStatus()).claude.state, 'saved')

    // A server that isn't the paired coordinator gets no status, only a refused handshake.
    for (const identity of ['bench-guest', 'other-ca']) {
      const impostor = createTlsServer(
        identity === 'other-ca'
          ? { ...(await selfSigned(root)), requestCert: true, rejectUnauthorized: false }
          : {
              ...(await pairing(join(root, 'bench-guest'))),
              requestCert: true,
            },
      )
      const received: Buffer[] = []
      impostor.on('secureConnection', (socket: TLSSocket) => {
        socket.on('data', (data: Buffer) => received.push(data))
        socket.on('error', () => socket.destroy())
      })
      impostor.on('tlsClientError', () => {})
      impostor.listen(0, '127.0.0.1')
      await once(impostor, 'listening')
      testCleanup(t).after(() => impostor.close())
      const address = impostor.address()
      assert.ok(address && typeof address === 'object')
      const relayed = await relayStatus(t, socketPath, address.port)
      await relayed.closed
      assert.deepEqual(received, [], identity + ' received a status frame')
    }
  })

  test('each provider reads independently: one not answering leaves the other answered', async (t) => {
    const root = await scratch(t, 'status-independent-')
    const { bridge, port } = await coordinator(t, root, { deadlineMs: 1000, peerWaitMs: 100 })
    const claudeSocket = await statusService(t, root, 'claude', async () => ({
      provider: 'claude',
      state: 'not_saved',
      ...noVersion,
    }))
    await relayStatus(t, claudeSocket, port)
    // Codex's credential process takes the request and never answers.
    const silent = await fakeStatusPeer(t, root, port, 'codex', async () => undefined)
    const started = Date.now()
    const status = await bridge.providerStatus()
    assert.ok(Date.now() - started < 1500)
    assert.strictEqual(status.claude.state, 'not_saved')
    assert.deepEqual(status.codex, { state: 'unknown', reason: 'timeout' })
    // The coordinator abandons it by closing the connection, which ends the guest's work on it.
    await silent.closed
  })

  test('the guest reports a timeout only once its work is cleaned up', async (t) => {
    const root = await scratch(t, 'status-guest-deadline-')
    const { bridge, port } = await coordinator(t, root, { deadlineMs: 3000, peerWaitMs: 100 })
    let cleanedAt = 0
    let reads = 0
    let reap = 80
    const socketPath = await statusService(
      t,
      root,
      'codex',
      (signal) => {
        reads++
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            // Stopping and reaping the account process takes a moment.
            setTimeout(() => {
              cleanedAt = Date.now()
              reject(signal.reason)
            }, reap)
          })
        })
      },
      900,
    )
    const relayed = await relayStatus(t, socketPath, port)
    const started = Date.now()
    const status = await bridge.providerStatus()
    const answeredAt = Date.now()
    assert.ok(answeredAt - started < 2000)
    assert.deepEqual(status.codex, { state: 'unknown', reason: 'timeout' })
    assert.ok(cleanedAt > 0 && cleanedAt <= answeredAt)

    // A budget too short to leave room for cleanup starts no read at all.
    const before = reads
    assert.deepEqual((await bridge.providerStatus(250)).codex, {
      state: 'unknown',
      reason: 'timeout',
    })
    assert.strictEqual(reads, before)

    // Cleanup that isn't confirmed in time closes the connection without an answer.
    reap = 5000
    assert.strictEqual((await bridge.providerStatus()).codex.state, 'unknown')
    await relayed.closed
  })

  /** Reads through the coordinator until Codex's check in progress has finished. */
  async function checkedThrough(bridge: { providerStatus: () => Promise<BridgeProviderStatuses> }) {
    for (let i = 0; i < 40; i++) {
      const status = await bridge.providerStatus()
      const codex = status.codex
      const running =
        (codex.state === 'unknown' && codex.reason === 'checking') ||
        ('refreshing' in codex && codex.refreshing)
      if (!running) {
        return status
      }
      await delay(250)
    }
    assert.fail('timed out waiting for the Codex check')
  }

  test('a Codex check slower than the request answers checking at once, then the result with its time', async (t) => {
    const root = await scratch(t, 'status-slow-codex-')
    const { bridge, port } = await coordinator(t, root, { deadlineMs: 1800, peerWaitMs: 100 })
    const store = signins(root)
    await signIn(store)
    // `account/read` finishes only when the test says so, after the request budget has passed.
    let finish!: () => void
    const finished = new Promise<boolean>((resolve) => (finish = () => resolve(true)))
    const account = new CodexAccount(store, () => ({
      initialize: async () => {},
      close: async () => {},
      connected: () => finished,
      request: async () => device,
    }))
    const socketPath = await statusService(t, root, 'codex', codexStatusReader(account, store))
    await relayStatus(t, socketPath, port)

    const started = Date.now()
    const first = await bridge.providerStatus()
    assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`)
    assert.deepEqual(first.codex, { state: 'unknown', reason: 'checking' })
    await delay(2000)
    assert.deepEqual((await bridge.providerStatus()).codex, {
      state: 'unknown',
      reason: 'checking',
    })

    const finishedAt = Date.now()
    finish()
    const later = await checkedThrough(bridge)
    assert.ok(later.codex.state === 'signed_in' && !later.codex.refreshing)
    const checkedAt = Date.parse(later.codex.checked_at)
    assert.ok(checkedAt >= finishedAt - 50 && checkedAt <= Date.now())
  })

  test('a read alone asks the guest for no check, and an answer says how old its check is', async (t) => {
    const root = await scratch(t, 'status-read-alone-')
    const { bridge, port } = await coordinator(t, root, { deadlineMs: 1000, peerWaitMs: 500 })
    const requests: Record<string, Record<string, unknown>[]> = { claude: [], codex: [] }
    let codexAnswer: Record<string, unknown> = {
      provider: 'codex',
      state: 'signed_in',
      age_ms: 0,
      refreshing: false,
      ...noVersion,
    }
    await fakeStatusPeer(t, root, port, 'claude', async (request) => {
      requests.claude.push(request)
      return { provider_status: { provider: 'claude', state: 'not_saved', ...noVersion } }
    })
    const codex = await fakeStatusPeer(t, root, port, 'codex', async (request) => {
      requests.codex.push(request)
      return { provider_status: codexAnswer }
    })
    await waitFor(async () => {
      const status = await bridge.providerStatus()
      return status.claude.state !== 'unknown' && status.codex.state !== 'unknown'
    }, 'both status connections')

    // An answer from a check just now, with nothing refreshing. Claude is read on every request.
    const before = Date.now()
    const asked = { claude: requests.claude.length, codex: requests.codex.length }
    const forced = await bridge.providerStatus(undefined, true)
    const after = Date.now()
    // Each guest is read once more, with the same request as any read: a check is the recheck
    // command's to start (`credentials/credential-command.ts`).
    assert.strictEqual(requests.claude.length, asked.claude + 1)
    assert.strictEqual(requests.codex.length, asked.codex + 1)
    assert.deepEqual(Object.keys(requests.codex.at(-1)!).sort(), ['status', 'within_ms'])
    for (const status of [forced.claude, forced.codex]) {
      assert.ok('checked_at' in status)
      const checkedAt = Date.parse(status.checked_at)
      assert.ok(checkedAt >= before && checkedAt <= after)
    }
    assert.ok(forced.codex.state === 'signed_in' && forced.codex.refreshing === false)
    assert.strictEqual(forced.claude.state, 'not_saved')

    // An answer from a check 90 s ago, with a new one running, is dated then.
    codexAnswer = {
      provider: 'codex',
      state: 'signed_out',
      age_ms: 90_000,
      refreshing: true,
      ...noVersion,
    }
    const aged = (await bridge.providerStatus()).codex
    assert.ok(aged.state === 'signed_out' && aged.refreshing)
    assert.ok(Math.abs(Date.parse(aged.checked_at) - (Date.now() - 90_000)) < 1000)

    // No check finished yet.
    codexAnswer = { provider: 'codex', state: 'checking', ...noVersion }
    assert.deepEqual((await bridge.providerStatus()).codex, {
      state: 'unknown',
      reason: 'checking',
    })

    // An answer with a bad age, or with part of the shape missing, is refused.
    codexAnswer = { provider: 'codex', state: 'signed_in', age_ms: 5, ...noVersion }
    assert.deepEqual((await bridge.providerStatus()).codex, {
      state: 'unknown',
      reason: 'service_unavailable',
    })
    await codex.closed
    const refused = [
      { provider: 'codex', state: 'signed_in', age_ms: -1, refreshing: false, ...noVersion },
      // A version 1 answer, which names no version.
      { provider: 'codex', state: 'signed_in', age_ms: 0, refreshing: false },
      { provider: 'codex', state: 'signed_in', age_ms: 0, refreshing: false, version_id: null },
      { provider: 'codex', state: 'checking', ...noVersion, version_id: 'not-a-version' },
    ]
    for (const answer of refused) {
      const peer = await fakeStatusPeer(t, root, port, 'codex', async () => ({
        provider_status: answer,
      }))
      assert.deepEqual(
        (await bridge.providerStatus()).codex,
        { state: 'unknown', reason: 'service_unavailable' },
        JSON.stringify(answer),
      )
      await peer.closed
    }
  })

  test('a read alone waits for the status connection a plain read has borrowed', async (t) => {
    const root = await scratch(t, 'status-borrowed-')
    const { bridge, port } = await coordinator(t, root, { deadlineMs: 1800, peerWaitMs: 100 })
    const requests: Record<string, unknown>[] = []
    let slow = false
    await fakeStatusPeer(t, root, port, 'codex', async (request) => {
      requests.push(request)
      // The plain read's answer takes longer than the short wait for an absent connection.
      if (slow) {
        slow = false
        await delay(400)
      }
      return {
        provider_status: {
          provider: 'codex',
          state: 'signed_in',
          age_ms: 0,
          refreshing: false,
          ...noVersion,
        },
      }
    })
    await waitFor(async () => (await bridge.providerStatus()).codex.state === 'signed_in', 'Codex')
    requests.length = 0
    slow = true
    const plain = bridge.providerStatus()
    await waitFor(() => requests.length === 1, 'the plain read')
    const alone = await bridge.providerStatus(undefined, true)
    assert.strictEqual(alone.codex.state, 'signed_in')
    assert.strictEqual((await plain).codex.state, 'signed_in')
    // It reached the guest itself rather than sharing the plain read's answer.
    assert.strictEqual(requests.length, 2)

    // Two reads alone at once each reach the guest: the first may predate a credential change.
    requests.length = 0
    await Promise.all([
      bridge.providerStatus(undefined, true),
      bridge.providerStatus(undefined, true),
    ])
    assert.strictEqual(requests.length, 2)
    // Control: two plain reads at once share one.
    requests.length = 0
    await Promise.all([bridge.providerStatus(), bridge.providerStatus()])
    assert.strictEqual(requests.length, 1)
  })

  test('older, missing, busy and unreachable guests read as unknown, never signed out', async (t) => {
    const root = await scratch(t, 'status-unknown-')
    const { bridge, port } = await coordinator(t, root, { deadlineMs: 500, peerWaitMs: 50 })

    // Nothing paired is connected.
    assert.deepEqual(await bridge.providerStatus(), {
      claude: { state: 'unknown', reason: 'vm_unreachable' },
      codex: { state: 'unknown', reason: 'vm_unreachable' },
    })

    // A Codex credential service from an older image greets with version 1 and is refused. A
    // Claude relay offer alone cannot establish that a paired VM is reachable.
    const older = await legacyStatusPeer(t, root, port, 'codex')
    await once(older, 'close')
    // Nothing else is connected, yet Codex still reads as outdated rather than unreachable.
    assert.deepEqual(await bridge.providerStatus(), {
      claude: { state: 'unknown', reason: 'vm_unreachable' },
      codex: { state: 'unknown', reason: 'guest_outdated' },
    })
    await laneOffer(t, port, 'claude')
    assert.deepEqual(await bridge.providerStatus(), {
      claude: { state: 'unknown', reason: 'vm_unreachable' },
      codex: { state: 'unknown', reason: 'guest_outdated' },
    })

    // A busy Codex service; and a Claude answer carrying a secret, which is refused.
    // A current Codex service clears the outdated mark.
    await fakeStatusPeer(t, root, port, 'codex', async () => ({
      provider_status: { provider: 'codex', state: 'busy' },
    }))
    const leaking = await fakeStatusPeer(t, root, port, 'claude', async () => ({
      provider_status: {
        provider: 'claude',
        state: 'saved',
        saved_at: null,
        ...noVersion,
        token,
      },
    }))
    await waitFor(async () => {
      const status = await bridge.providerStatus()
      return status.codex.state === 'unknown' && status.codex.reason === 'busy'
    }, 'the busy Codex service')
    const status = await bridge.providerStatus()
    assert.ok(!JSON.stringify(status).includes(token))
    assert.strictEqual(status.claude.state, 'unknown')
    await leaking.closed
  })

  for (const protocol of ['bench-provider-status/1', 'bench-provider-status/2']) {
    test(`a status service that greets with ${protocol} reads as outdated until a current one connects`, async (t) => {
      const root = await scratch(t, 'status-outdated-')
      const { bridge, port } = await coordinator(t, root, { deadlineMs: 500, peerWaitMs: 50 })
      for (const provider of ['claude', 'codex'] as const) {
        const older = await legacyStatusPeer(t, root, port, provider, protocol)
        await once(older, 'close')
      }
      assert.deepEqual(await bridge.providerStatus(), {
        claude: { state: 'unknown', reason: 'guest_outdated' },
        codex: { state: 'unknown', reason: 'guest_outdated' },
      })

      // Current services answering as the earlier protocol did: refused, never passed on.
      const revision = randomUUID()
      const claude = await fakeStatusPeer(t, root, port, 'claude', async () => ({
        provider_status: { provider: 'claude', state: 'not_saved', revision, ...noVersion },
      }))
      const signingIn = { state: 'signing_in', age_ms: 0, refreshing: false }
      const codex = await fakeStatusPeer(t, root, port, 'codex', async () => ({
        provider_status: { provider: 'codex', ...signingIn, ...noVersion },
      }))
      await waitFor(async () => {
        const status = await bridge.providerStatus()
        return [status.claude, status.codex].every(
          (read) => read.state === 'unknown' && read.reason === 'service_unavailable',
        )
      }, 'both refused answers')
      await Promise.all([claude.closed, codex.closed])

      // The same greeting with this protocol's answers is read.
      await fakeStatusPeer(t, root, port, 'claude', async () => ({
        provider_status: { provider: 'claude', state: 'not_saved', ...noVersion },
      }))
      await fakeStatusPeer(t, root, port, 'codex', async () => ({
        provider_status: { provider: 'codex', ...signingIn, state: 'signed_out', ...noVersion },
      }))
      await waitFor(async () => {
        const status = await bridge.providerStatus()
        return status.claude.state === 'not_saved' && status.codex.state === 'signed_out'
      }, 'both current answers')
    })
  }

  test('a status read overlaps an active turn on the same provider', async (t) => {
    const root = await scratch(t, 'status-turn-')
    const { bridge, port } = await coordinator(t, root)
    const turn = await laneOffer(t, port, 'codex')
    const store = signins(root)
    const version = await signIn(store)
    const account = new CodexAccount(store, (home) => {
      // The check reads the default version a turn uses, beside the turn.
      assert.strictEqual(home, store.path(version))
      return {
        initialize: async () => {},
        close: async () => {},
        connected: async () => true,
        request: async () => device,
      }
    })
    const socketPath = await statusService(t, root, 'codex', codexStatusReader(account, store))
    await relayStatus(t, socketPath, port)
    // The turn relay's lane stays open; the status read doesn't wait for it.
    assert.strictEqual((await checkedThrough(bridge)).codex.state, 'signed_in')
    assert.strictEqual(turn.destroyed, false)
  })

  /** A certificate from another CA, for a server that is not the paired coordinator. */
  async function selfSigned(root: string) {
    const other = join(root, 'other')
    await mkdir(other)
    await pairedCertificates(other)
    return pairing(join(other, 'bench-coordinator'))
  }

  test('status connections leave every lane offer in place', async (t) => {
    const root = await scratch(t, 'status-capacity-')
    const { bridge, port } = await coordinator(t, root)
    const turns: Socket[] = []
    // The most lane offers the coordinator keeps: one per slot.
    for (let i = 0; i < MAX_SESSION_SLOTS; i++) {
      turns.push(await laneOffer(t, port, 'codex'))
    }
    for (const provider of ['claude', 'codex'] as const) {
      const socketPath = await statusService(t, root, provider, async () =>
        provider === 'claude'
          ? { provider, state: 'not_saved', ...noVersion }
          : { provider, state: 'signed_out', age_ms: 0, refreshing: false, ...noVersion },
      )
      await relayStatus(t, socketPath, port)
    }
    const status = await bridge.providerStatus()
    assert.strictEqual(status.claude.state, 'not_saved')
    assert.strictEqual(status.codex.state, 'signed_out')
    // One more offer is still refused.
    const ninth = await laneOffer(t, port, 'codex')
    await once(ninth, 'close')
    assert.ok(turns.every((socket) => !socket.destroyed))
  })

  test('a status read that fails unexpectedly answers unavailable and keeps its error', async (t) => {
    const root = await scratch(t, 'status-read-failed-')
    const { bridge, port } = await coordinator(t, root)
    const log = captureLogs(t)
    let fails = true
    const socketPath = await statusService(
      t,
      root,
      'claude',
      async () => {
        if (fails) {
          throw new Error('store_read_failed')
        }
        return { provider: 'claude', state: 'not_saved', ...noVersion }
      },
      undefined,
    )
    await relayStatus(t, socketPath, port)
    // The coordinator shows a guest's `unavailable` as unknown.
    assert.containSubset((await bridge.providerStatus()).claude, {
      state: 'unknown',
      reason: 'service_unavailable',
    })
    assert.containSubset(log.records, [
      {
        event: 'provider_status_read_retrying',
        error: { cause: { message: 'store_read_failed' } },
      },
    ])
    fails = false
    assert.strictEqual((await bridge.providerStatus()).claude.state, 'not_saved')
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['provider_status_read_retrying', 'provider_status_read_recovered'],
    )
  })

  test("one provider's relays cannot take the other's status connections", async (t) => {
    const root = await scratch(t, 'status-per-provider-')
    const { bridge, port } = await coordinator(t, root)
    const claudeSocket = await statusService(t, root, 'claude', async () => ({
      provider: 'claude',
      state: 'not_saved',
      ...noVersion,
    }))
    const extra: Promise<unknown>[] = []
    for (let i = 0; i < 4; i++) {
      extra.push((await relayStatus(t, claudeSocket, port)).closed)
    }
    // Claude keeps two; the others are refused.
    await Promise.race(extra)
    const codexSocket = await statusService(t, root, 'codex', async () => ({
      provider: 'codex',
      state: 'signed_in',
      age_ms: 0,
      refreshing: false,
      ...noVersion,
    }))
    await relayStatus(t, codexSocket, port)
    const status = await bridge.providerStatus()
    assert.strictEqual(status.claude.state, 'not_saved')
    assert.strictEqual(status.codex.state, 'signed_in')
  })
})
