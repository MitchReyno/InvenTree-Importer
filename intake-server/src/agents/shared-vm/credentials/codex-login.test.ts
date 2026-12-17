import { systemClock } from '#/time/clock.ts'
import { useSystemClock, useClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, type TestContext, describe, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CodexAccount, parseDevice, type AccountRpc } from './codex-login.ts'
import { VersionStore } from './credential-versions.ts'
import type { RetireClient } from './credential-command.ts'

useSystemClock()

describe('shared-vm-codex-login', () => {
  const id = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const device = {
    type: 'chatgptDeviceCode',
    loginId: id,
    verificationUrl: 'https://auth.openai.com/codex/device',
    userCode: 'ABCD-1234',
  }

  async function signins(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'codex-login-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return new VersionStore(join(root, 'codex-versions', 'signin'))
  }

  /**
   * A fake app-server per home, as Codex keeps a sign-in in its home: a completed device login
   * writes `auth.json` there, and `account/logout` removes it.
   */
  function fakeCodex(
    options: {
      completion?: Record<string, unknown>
      connected?: boolean
      /** The login ID each start answers, in order; every start answers `id` without it. */
      loginIds?: string[]
    } = {},
  ) {
    const calls: Array<{ home: string; method: string; loginId?: unknown }> = []
    const state = {
      completion: options.completion,
      connected: options.connected ?? true,
      cancelFails: false,
    }
    const loginIds = [...(options.loginIds ?? [])]
    const factory = (home: string): AccountRpc => ({
      get completion() {
        return state.completion
      },
      initialize: async () => {
        calls.push({ home, method: 'initialize' })
      },
      close: async () => {},
      connected: async () => {
        calls.push({ home, method: 'account/read' })
        if (state.completion?.success === true && state.connected) {
          await writeFile(join(home, 'auth.json'), JSON.stringify({ home }))
        }
        return state.connected && (state.completion?.success === true || home.includes('/signin/'))
      },
      request: async (method: string, params?: unknown) => {
        const named = params as { loginId?: unknown } | undefined
        calls.push({ home, method, loginId: named?.loginId })
        if (method === 'account/logout') {
          await rm(join(home, 'auth.json'), { force: true })
        }
        if (method === 'account/login/cancel' && state.cancelFails) {
          throw new Error('cancel_failed')
        }
        if (method === 'account/login/start') {
          return { ...device, loginId: loginIds.shift() ?? id }
        }
        return device
      },
    })
    return { factory, calls, state }
  }

  function keeper(inUse: Set<string> = new Set()) {
    const retired: string[] = []
    const released: string[] = []
    const client: RetireClient = {
      retire: async (versionId) => {
        if (inUse.has(versionId)) {
          return 'in_use'
        }
        retired.push(versionId)
        return 'retired'
      },
      release: async (versionId) => {
        released.push(versionId)
      },
    }
    return { client, retired, released }
  }

  test("today's start and status promote a completed sign-in to the default version", async (t) => {
    const store = await signins(t)
    const codex = fakeCodex()
    const account = new CodexAccount(store, codex.factory)
    assert.deepEqual(await account.action('status'), { state: 'disconnected' })
    assert.strictEqual((await account.action('start')).state, 'pending')
    await expect(account.action('cancel', 'another-login')).rejects.toThrow()
    codex.state.completion = { loginId: 'another-login', success: true }
    assert.strictEqual((await account.action('status', id)).state, 'pending')
    assert.deepEqual((await store.list()).versions, [])
    codex.state.completion = { loginId: id, success: true }
    assert.deepEqual(await account.action('status', id), { state: 'connected' })
    const listed = await store.list()
    assert.strictEqual(listed.versions.length, 1)
    assert.strictEqual(listed.default, listed.versions[0]!.version_id)
    // A restarted management process sees the same default.
    const restarted = new CodexAccount(store, codex.factory)
    assert.deepEqual(await restarted.action('status'), { state: 'connected' })
    assert.deepEqual(await restarted.action('disconnect'), { state: 'disconnected' })
    assert.ok(codex.calls.some((call) => call.method === 'account/logout'))
    assert.strictEqual((await store.list()).default, null)
    assert.deepEqual((await store.list()).versions, [])
  })

  test('denial, cancelled, interrupted and unconfirmed sign-ins make no version', async (t) => {
    const store = await signins(t)
    const codex = fakeCodex({ completion: { loginId: id, success: false }, connected: false })
    const account = new CodexAccount(store, codex.factory)
    await account.action('start')
    assert.deepEqual(await account.action('status', id), { state: 'denied' })
    await account.action('start')
    codex.state.completion = { loginId: id, success: true }
    await expect(account.action('status', id)).rejects.toThrow()
    await account.action('start')
    await account.action('cancel', id)
    await expect(account.action('status', id)).rejects.toThrow()
    assert.deepEqual(await account.action('status'), { state: 'disconnected' })
    assert.deepEqual((await store.list()).versions, [])
    // No staging home is left behind.
    assert.deepEqual(
      (await readdir(store.directory)).filter((name) => name.startsWith('.incoming-')),
      [],
    )
    assert.throws(() =>
      parseDevice({ ...device, verificationUrl: 'https://example.org/codex/device' }),
    )
  })

  test('expiry cancels the native login and discards even a late successful completion', async (t) => {
    const store = await signins(t)
    const when = Date.now()
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: when })
    const codex = fakeCodex({ completion: { loginId: id, success: true } })
    const account = new CodexAccount(store, codex.factory)
    await account.action('start')
    vi.setSystemTime(when + 16 * 60_000)
    vi.advanceTimersByTime(10_000)
    // Until the background cancel has closed the login and removed its staging home.
    const staging = async () =>
      (await readdir(store.directory)).filter((name) => name.startsWith('.incoming-'))
    for (let i = 0; i < 100 && (await staging()).length > 0; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5))
    }
    assert.deepEqual(await account.action('status', id), { state: 'disconnected' })
    assert.ok(codex.calls.some((call) => call.method === 'account/login/cancel'))
    assert.deepEqual((await store.list()).versions, [])
  })

  test('a staging home a stopped process left is swept, and never becomes a version', async (t) => {
    const store = await signins(t)
    await mkdir(join(store.directory, '.incoming-0123456789abcdef0123456789abcdef'), {
      recursive: true,
    })
    await store.sweepIncomplete()
    assert.deepEqual(await readdir(store.directory), ['store.json'])
  })

  test('a hold completed while another account is in use becomes a version, never the default', async (t) => {
    const store = await signins(t)
    const inUse = await store.create(
      async (home) => writeFile(join(home, 'auth.json'), '{"in":"use"}'),
      { checked: 'imported', modelCount: null, contentHash: 'h' },
    )
    await store.setDefault(inUse)
    const codex = fakeCodex()
    const owner = '11111111-1111-4111-8111-111111111111'
    const otherOwner = '22222222-2222-4222-8222-222222222222'
    const account = new CodexAccount(store, codex.factory)
    const started = await account.action('start_sign_in_hold', undefined, owner)
    assert.strictEqual(started.state, 'pending')
    // Another database cannot poll or cancel this pending login.
    await expect(account.action('poll_sign_in_hold', id, otherOwner)).rejects.toThrow()
    await expect(account.action('cancel_sign_in_hold', id, otherOwner)).rejects.toThrow()
    // Nor can today's dialog, whose first poll names no login: it sees no device code.
    await expect(account.action('status')).rejects.toThrow()
    await expect(account.action('status', id)).rejects.toThrow()
    await expect(account.action('cancel', id)).rejects.toThrow()
    codex.state.completion = { loginId: id, success: true }
    const held = await account.action('poll_sign_in_hold', id, owner)
    assert.ok(held.state === 'held')
    assert.notStrictEqual(held.versionId, inUse)
    assert.strictEqual((await store.list()).default, inUse)
    const created = (await store.list()).versions.find((v) => v.version_id === held.versionId)
    assert.strictEqual(created?.owner_id, owner)
    // A later poll by the owner answers the same version; another database sees expired.
    assert.deepEqual(await account.action('poll_sign_in_hold', id, owner), held)
    assert.deepEqual(await account.action('poll_sign_in_hold', id, otherOwner), {
      state: 'expired',
    })
    const stored = await readdir(store.directory)
    for (const name of stored.filter((entry) => entry.endsWith('.json'))) {
      assert.notMatch(await readFile(join(store.directory, name), 'utf8'), /ABCD-1234/)
    }
  })

  test('closing the dialog cancels a pending hold, and nothing is left of it', async (t) => {
    const store = await signins(t)
    const codex = fakeCodex()
    const owner = '11111111-1111-4111-8111-111111111111'
    const account = new CodexAccount(store, codex.factory)
    await account.action('start_sign_in_hold', undefined, owner)
    assert.deepEqual(await account.action('cancel_sign_in_hold', id, owner), {
      state: 'disconnected',
    })
    assert.ok(codex.calls.some((call) => call.method === 'account/login/cancel'))
    assert.deepEqual(await account.action('poll_sign_in_hold', id, owner), { state: 'expired' })
    assert.deepEqual((await store.list()).versions, [])
  })

  describe('a start while a hold login is pending', () => {
    const owner = '11111111-1111-4111-8111-111111111111'
    const otherOwner = '22222222-2222-4222-8222-222222222222'
    const second = 'c1a2b3c4-0000-4000-8000-000000000002'

    const stagingHomes = async (store: VersionStore) =>
      (await readdir(store.directory)).filter((entry) => !entry.endsWith('.json'))

    test("the same database's start cancels the pending login and answers a new one", async (t) => {
      const store = await signins(t)
      const codex = fakeCodex({ loginIds: [id, second] })
      const account = new CodexAccount(store, codex.factory)
      const first = await account.action('start_sign_in_hold', undefined, owner)
      assert.ok(first.state === 'pending' && first.loginId === id)
      const firstHomes = await stagingHomes(store)
      assert.strictEqual(firstHomes.length, 1)

      const replaced = await account.action('start_sign_in_hold', undefined, owner)
      assert.ok(replaced.state === 'pending' && replaced.loginId === second)
      assert.deepEqual(
        codex.calls.filter((call) => call.method === 'account/login/cancel').map((c) => c.loginId),
        [id],
      )
      const homes = await stagingHomes(store)
      assert.strictEqual(homes.length, 1)
      assert.notDeepEqual(homes, firstHomes)

      // The old login's dialog reads it as expired, and its late cancel ends nothing.
      assert.deepEqual(await account.action('poll_sign_in_hold', id, owner), { state: 'expired' })
      assert.deepEqual(await account.action('cancel_sign_in_hold', id, owner), {
        state: 'expired',
      })
      assert.strictEqual(
        codex.calls.filter((call) => call.method === 'account/login/cancel').length,
        1,
      )
      // Another database still cannot ask about either login.
      await expect(account.action('poll_sign_in_hold', id, otherOwner)).rejects.toThrow()
      assert.strictEqual(
        (await account.action('poll_sign_in_hold', second, owner)).state,
        'pending',
      )
      codex.state.completion = { loginId: second, success: true }
      const held = await account.action('poll_sign_in_hold', second, owner)
      assert.strictEqual(held.state, 'held')
      assert.strictEqual((await store.list()).versions.length, 1)
    })

    test('a completed login still answers its version while a new login is pending', async (t) => {
      const store = await signins(t)
      const codex = fakeCodex({ loginIds: [id, second] })
      const account = new CodexAccount(store, codex.factory)
      await account.action('start_sign_in_hold', undefined, owner)
      codex.state.completion = { loginId: id, success: true }
      const held = await account.action('poll_sign_in_hold', id, owner)
      assert.ok(held.state === 'held')
      codex.state.completion = undefined

      const next = await account.action('start_sign_in_hold', undefined, owner)
      assert.ok(next.state === 'pending' && next.loginId === second)
      assert.deepEqual(await account.action('poll_sign_in_hold', id, owner), held)
      assert.strictEqual(
        (await account.action('poll_sign_in_hold', second, owner)).state,
        'pending',
      )
    })

    test('a login approved but never polled is abandoned, and makes no version', async (t) => {
      const store = await signins(t)
      const codex = fakeCodex({ loginIds: [id, second] })
      const account = new CodexAccount(store, codex.factory)
      await account.action('start_sign_in_hold', undefined, owner)
      codex.state.completion = { loginId: id, success: true }
      const replaced = await account.action('start_sign_in_hold', undefined, owner)
      assert.ok(replaced.state === 'pending' && replaced.loginId === second)
      assert.deepEqual((await store.list()).versions, [])
      // The old login's completion is not the new login's.
      assert.strictEqual(
        (await account.action('poll_sign_in_hold', second, owner)).state,
        'pending',
      )
    })

    test('a cancel the provider fails still abandons the old login and starts the new one', async (t) => {
      const store = await signins(t)
      const codex = fakeCodex({ loginIds: [id, second] })
      const account = new CodexAccount(store, codex.factory)
      await account.action('start_sign_in_hold', undefined, owner)
      codex.state.cancelFails = true
      const replaced = await account.action('start_sign_in_hold', undefined, owner)
      assert.ok(replaced.state === 'pending' && replaced.loginId === second)
      assert.strictEqual((await stagingHomes(store)).length, 1)
    })

    test("another database's start is refused, and the pending login is unchanged", async (t) => {
      const store = await signins(t)
      const codex = fakeCodex({ loginIds: [id, second] })
      const account = new CodexAccount(store, codex.factory)
      await account.action('start_sign_in_hold', undefined, owner)
      await expect(account.action('start_sign_in_hold', undefined, otherOwner)).rejects.toThrow()
      assert.strictEqual(
        codex.calls.filter((call) => call.method === 'account/login/cancel').length,
        0,
      )
      assert.strictEqual((await account.action('poll_sign_in_hold', id, owner)).state, 'pending')
    })

    test("a start is refused while today's dialog has a login pending, and it is unchanged", async (t) => {
      const store = await signins(t)
      const codex = fakeCodex({ loginIds: [id, second] })
      const account = new CodexAccount(store, codex.factory)
      await account.action('start')
      await expect(account.action('start_sign_in_hold', undefined, owner)).rejects.toThrow()
      await expect(account.action('start')).rejects.toThrow()
      assert.strictEqual(
        codex.calls.filter((call) => call.method === 'account/login/cancel').length,
        0,
      )
      assert.strictEqual((await account.action('status', id)).state, 'pending')
    })
  })

  test('deleting a sign-in version logs it out first, and a version a turn holds is refused', async (t) => {
    const store = await signins(t)
    const owner = '11111111-1111-4111-8111-111111111111'
    const otherOwner = '22222222-2222-4222-8222-222222222222'
    const make = () =>
      store.create(async (home) => writeFile(join(home, 'auth.json'), '{}'), {
        checked: 'provider',
        modelCount: null,
        ownerId: owner,
        contentHash: String(Math.random()),
      })
    const held = await make()
    const spare = await make()
    const codex = fakeCodex()
    const turnKeeper = keeper(new Set([held]))
    const account = new CodexAccount(store, codex.factory, { keeper: turnKeeper.client })
    assert.strictEqual(await account.deleteVersion(spare, otherOwner), 'not_owned')
    assert.strictEqual(await account.deleteVersion(held, owner), 'in_use')
    assert.ok(!codex.calls.some((call) => call.method === 'account/logout'))
    assert.strictEqual(await account.deleteVersion(spare, owner), 'deleted')
    const logout = codex.calls.find((call) => call.method === 'account/logout')
    assert.strictEqual(logout?.home, store.path(spare))
    assert.deepEqual(
      (await store.list()).versions.map((version) => version.version_id),
      [held],
    )
    // A retry after the files went, as when the first attempt stopped before the keeper's release.
    turnKeeper.released.length = 0
    assert.strictEqual(await account.deleteVersion(spare, owner), 'deleted')
    assert.deepEqual(turnKeeper.released, [spare])
  })

  test('a status read for another version stops the running check, whose result is never reported for it', async (t) => {
    const store = await signins(t)
    const make = (tag: string) =>
      store.create(async (home) => writeFile(join(home, 'auth.json'), tag), {
        checked: 'provider',
        modelCount: null,
        contentHash: tag,
      })
    const first = await make('first')
    const second = await make('second')
    let release!: () => void
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    const reads: string[] = []
    const factory = (home: string): AccountRpc => ({
      completion: undefined,
      initialize: async () => {},
      close: async () => {},
      request: async () => ({}),
      connected: async () => {
        reads.push(home)
        if (home === store.path(first)) {
          await slow
          return true
        }
        return false
      },
    })
    useClock(t, { ...systemClock, now: () => 0 })
    const account = new CodexAccount(store, factory)
    assert.deepEqual(await account.readStatus(false, undefined, first), { state: 'checking' })
    assert.deepEqual(await account.readStatus(false, undefined, second), { state: 'checking' })
    release()
    for (let i = 0; i < 50 && reads.length < 2; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5))
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    const answer = await account.readStatus(false, undefined, second)
    assert.ok(answer.state === 'signed_out', JSON.stringify(answer))
  })

  test("disconnecting while a turn holds the sign-in is refused, and the turn's sign-in is untouched", async (t) => {
    const store = await signins(t)
    const held = await store.create(
      async (home) => writeFile(join(home, 'auth.json'), '{"held":1}'),
      {
        checked: 'provider',
        modelCount: null,
        contentHash: 'held',
      },
    )
    await store.setDefault(held)
    const codex = fakeCodex()
    const account = new CodexAccount(store, codex.factory, {
      keeper: keeper(new Set([held])).client,
    })
    await expect(account.action('disconnect')).rejects.toThrow()
    assert.strictEqual(await readFile(join(store.path(held), 'auth.json'), 'utf8'), '{"held":1}')
    assert.ok(!codex.calls.some((call) => call.method === 'account/logout'))
    assert.strictEqual((await store.list()).default, held)
  })

  test('a pending hold leaves the default readable at once', async (t) => {
    const store = await signins(t)
    const chosen = await store.create(async (home) => writeFile(join(home, 'auth.json'), '{}'), {
      checked: 'provider',
      modelCount: null,
      contentHash: 'chosen',
    })
    await store.setDefault(chosen)
    const codex = fakeCodex()
    const owner = '11111111-1111-4111-8111-111111111111'
    const account = new CodexAccount(store, codex.factory)
    await account.action('start_sign_in_hold', undefined, owner)
    const answer = await Promise.race([
      account.readStatus(),
      new Promise((resolve) => setTimeout(() => resolve('spun'), 2000)),
    ])
    assert.notStrictEqual(answer, 'spun')
    await account.action('cancel_sign_in_hold', id, owner)
  })
})
