import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
// Every multi-step credential change records its intent first (design decision 3). Each change
// here is stopped after its Nth step, for every N, then the management process "restarts": new
// store and account objects run the same start-up the process runs, and the invariants are checked.
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { cleanupScope, testCleanup, type TestHooks } from '@invimport/test-kit'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { credentialStore, readClaudeToken } from './claude-credential.ts'
import { VersionStore, contentHash } from './credential-versions.ts'
import { importLegacyClaude, importLegacyCodex } from './credential-import.ts'
import { convertForRollback } from './credential-rollback.ts'
import type { CredentialProcessPaths } from './credential-process.ts'
import { prepareClaude, prepareCodex } from './credential-start.ts'
import { CodexAccount, type AccountRpc } from './codex-login.ts'
import { claudeVersionRunner, legacyRevision, type RetireClient } from './credential-command.ts'
import type { KeeperRetry } from './credential-intent.ts'

useSystemClock()

describe('shared-vm-credential-intent', () => {
  const loginId = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const userCode = 'ABCD-1234'
  const firstToken = 'sk-ant-oat01-intent-first'
  const olderToken = 'sk-ant-oat01-intent-changed-on-older'

  class Crash extends Error {}

  /** Throws after the Nth step while armed, and at every step after that, as a stopped process. */
  function crashAfter(n: number) {
    const hook = { armed: false, steps: 0, crashed: false }
    const checkpoint = (step: string) => {
      if (!hook.armed) {
        return
      }
      hook.steps += 1
      if (hook.crashed || hook.steps >= n) {
        hook.crashed = true
        throw new Crash(`stopped after step ${hook.steps} (${step})`)
      }
    }
    return { hook, checkpoint }
  }

  async function guest(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'intent-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const paths: CredentialProcessPaths = {
      claudeStore: join(root, 'claude-store'),
      claudeVersions: join(root, 'claude-versions'),
      codexVersions: join(root, 'codex-versions'),
      codexThreads: join(root, 'codex-threads', 'subscription'),
      codexState: join(root, 'codex-state'),
      pairDirectory: join(root, 'pair'),
      statusSocket: join(root, 'status.sock'),
      commandSocket: join(root, 'command.sock'),
      catalogSocket: join(root, 'catalog.sock'),
      readyFile: join(root, 'ready'),
    }
    await mkdir(paths.claudeStore)
    await mkdir(paths.codexState)
    const store = (kind: 'token' | 'signin', checkpoint?: (step: string) => void) =>
      new VersionStore(
        kind === 'token'
          ? join(paths.claudeVersions, 'token')
          : join(paths.codexVersions, 'signin'),
        { checkpoint },
      )
    return { root, paths, store }
  }

  type Guest = Awaited<ReturnType<typeof guest>>

  function saveLegacyToken(directory: string, secret: string | null) {
    const legacy = credentialStore(directory)
    try {
      legacy.change(legacy.status().revision, secret)
    } finally {
      legacy.close()
    }
  }

  async function legacyCodexHome(codexState: string, account: string) {
    const home = join(codexState, 'account')
    await mkdir(join(home, 'sessions', '2026', '12', '10'), { recursive: true })
    await mkdir(join(home, 'archived_sessions'), { recursive: true })
    await writeFile(join(home, 'auth.json'), JSON.stringify({ account }))
    await writeFile(join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), '{"turn":1}\n')
    await writeFile(join(home, 'archived_sessions', 'rollout-old.jsonl'), '{"old":1}\n')
    await writeFile(join(home, 'state_5.sqlite'), 'state-db-1')
    await writeFile(join(home, 'state_5.sqlite-wal'), 'state-wal-1')
    return home
  }

  /**
   * A turn keeper whose retirements persist across a management restart, as its journal does.
   * `failures` calls fail first, as a keeper the socket can't reach (`keeper.mjs` answers `release`
   * of a version it never retired with `released`).
   */
  function turnKeeper() {
    const retired = new Set<string>()
    const inUse = new Set<string>()
    const state = { failures: 0 }
    const reachable = () => {
      if (state.failures > 0) {
        state.failures -= 1
        throw new Error('keeper_retire_closed')
      }
    }
    const client: RetireClient = {
      retire: async (versionId) => {
        reachable()
        if (inUse.has(versionId)) {
          return 'in_use'
        }
        retired.add(versionId)
        return 'retired'
      },
      release: async (versionId) => {
        reachable()
        retired.delete(versionId)
      },
    }
    return { client, retired, inUse, state }
  }

  /** Retries at once, as many times as `delays` has entries. */
  function retryNow(times = 3): KeeperRetry {
    return { delaysMs: Array.from({ length: times }, () => 0), sleep: async () => {} }
  }

  type Keeper = ReturnType<typeof turnKeeper>

  /** The management process's start, with its keeper. */
  function startClaude(g: Guest, store: VersionStore, keeper: Keeper) {
    return prepareClaude(g.paths, store, {
      keeper: keeper.client,
      retry: retryNow(),
    })
  }

  function startCodex(g: Guest, store: VersionStore, account: CodexAccount, keeper: Keeper) {
    return prepareCodex(g.paths, store, {
      account,
      keeper: keeper.client,
      retry: retryNow(),
    })
  }

  /** Codex's app-server per home: a completed login writes `auth.json`, a logout removes it. */
  function fakeCodex() {
    const state: { completion?: Record<string, unknown>; logoutFails?: boolean } = {}
    const factory = (home: string): AccountRpc => ({
      get completion() {
        return state.completion
      },
      initialize: async () => {},
      close: async () => {},
      connected: async () => {
        if (state.completion?.success === true) {
          await writeFile(join(home, 'auth.json'), JSON.stringify({ signed: 'in' }))
        }
        return true
      },
      request: async (method: string) => {
        if (method === 'account/logout') {
          if (state.logoutFails) {
            throw new Error('codex_account_unavailable')
          }
          await rm(join(home, 'auth.json'), { force: true })
        }
        return {
          type: 'chatgptDeviceCode',
          loginId,
          verificationUrl: 'https://auth.openai.com/codex/device',
          userCode,
        }
      },
    })
    return { factory, state }
  }

  async function rollback(g: Awaited<ReturnType<typeof guest>>) {
    await convertForRollback({
      claudeStore: g.paths.claudeStore,
      codexState: g.paths.codexState,
      threads: g.paths.codexThreads,
      tokens: g.store('token'),
      signins: g.store('signin'),
    })
  }

  /**
   * Runs `scenario` stopped after step 1, 2, ... until a run finishes without stopping, so every
   * step is a stopping point once. Answers how many steps the whole change takes.
   */
  async function everyStop(
    context: TestHooks,
    scenario: (t: TestHooks, crash: ReturnType<typeof crashAfter>) => Promise<boolean>,
  ) {
    for (let n = 1; n < 100; n++) {
      let finished: boolean
      try {
        // Each stop owns what its scenario registers, cleaned up before the next stop starts.
        finished = await cleanupScope((stop) => scenario(stop, crashAfter(n)), context)
      } catch (error) {
        throw new Error(`the invariants failed after a stop at step ${n}`, { cause: error })
      }
      if (finished) {
        return n - 1
      }
    }
    throw new Error('the change never finished')
  }

  /**
   * Runs `change` armed; true when it finished before the stop. A change that catches the stop and
   * carries on, as one whose last step is best-effort does, still counts as stopped.
   */
  async function runStopped(crash: ReturnType<typeof crashAfter>, change: () => Promise<unknown>) {
    crash.hook.armed = true
    try {
      await change()
      return !crash.hook.crashed
    } catch (error) {
      if (!(error instanceof Crash)) {
        throw error
      }
      return false
    } finally {
      crash.hook.armed = false
    }
  }

  async function assertNoChangeRecorded(store: VersionStore) {
    assert.deepEqual(await store.intent(), { pending: null, rolledBack: false })
  }

  /** Every file under `root`, so no copy of the device code can hide anywhere. */
  async function everyFile(root: string): Promise<string[]> {
    const files: string[] = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const path = join(root, entry.name)
      if (entry.isDirectory()) {
        files.push(...(await everyFile(path)))
      } else {
        files.push(path)
      }
    }
    return files
  }

  /** The older release's sign-out: it renames the home, and never removes one (`0cc532518`). */
  async function olderReleaseSignOut(codexState: string, name: string) {
    await rename(join(codexState, 'account'), join(codexState, `signed-out-${name}`))
  }

  test('a Claude re-upgrade importing a token changed on the older release, stopped anywhere', async (context) => {
    const steps = await everyStop(context, async (t, crash) => {
      const g = await guest(t)
      const keeper = turnKeeper()
      saveLegacyToken(g.paths.claudeStore, firstToken)
      await startClaude(g, g.store('token'), keeper)
      await rollback(g)
      saveLegacyToken(g.paths.claudeStore, olderToken)

      const finished = await runStopped(crash, () =>
        importLegacyClaude(g.paths.claudeStore, g.store('token', crash.checkpoint), keeper.client),
      )
      const restarted = g.store('token')
      await startClaude(g, restarted, keeper)

      // The import decided on the older release's token; its own cleanup never undid that.
      const chosen = (await restarted.list()).default
      assert.notStrictEqual(chosen, null)
      assert.strictEqual(await restarted.readSecret(chosen!), olderToken)
      assert.ok(!keeper.retired.has(chosen!))
      assert.strictEqual(readClaudeToken(g.paths.claudeStore), undefined)
      await assertNoChangeRecorded(restarted)
      return finished
    })
    assert.ok(steps >= 4, `only ${steps} steps`)
  })

  test('a Claude re-upgrade after the token was removed on the older release, stopped anywhere', async (context) => {
    await everyStop(context, async (t, crash) => {
      const g = await guest(t)
      const keeper = turnKeeper()
      saveLegacyToken(g.paths.claudeStore, firstToken)
      await startClaude(g, g.store('token'), keeper)
      await rollback(g)
      saveLegacyToken(g.paths.claudeStore, null)

      const finished = await runStopped(crash, () =>
        importLegacyClaude(g.paths.claudeStore, g.store('token', crash.checkpoint), keeper.client),
      )
      const restarted = g.store('token')
      await startClaude(g, restarted, keeper)

      assert.strictEqual((await restarted.list()).default, null)
      await assertNoChangeRecorded(restarted)
      return finished
    })
  })

  test('a Codex re-upgrade after the older release resumed a thread and refreshed its sign-in, stopped anywhere', async (context) => {
    const steps = await everyStop(context, async (t, crash) => {
      const g = await guest(t)
      const keeper = turnKeeper()
      const codex = fakeCodex()
      const restart = (checkpoint?: (step: string) => void) => {
        const store = g.store('signin', checkpoint)
        return { store, account: new CodexAccount(store, codex.factory, { keeper: keeper.client }) }
      }
      await legacyCodexHome(g.paths.codexState, 'acct-1')
      const first = restart()
      await startCodex(g, first.store, first.account, keeper)
      await rollback(g)
      // The older release resumes thread a, checkpoints its database and refreshes its tokens.
      const home = join(g.paths.codexState, 'account')
      await writeFile(
        join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
        '{"turn":1}\n{"turn":2}\n',
      )
      await writeFile(join(home, 'state_5.sqlite'), 'state-db-2')
      await rm(join(home, 'state_5.sqlite-wal'))
      await writeFile(join(home, 'auth.json'), JSON.stringify({ account: 'acct-1-refreshed' }))

      const stopped = restart(crash.checkpoint)
      const finished = await runStopped(crash, () =>
        importLegacyCodex(g.paths.codexState, g.paths.codexThreads, stopped.store, keeper.client),
      )
      const restarted = restart()
      await startCodex(g, restarted.store, restarted.account, keeper)

      const chosen = (await restarted.store.list()).default
      assert.notStrictEqual(chosen, null)
      assert.strictEqual(
        await readFile(join(restarted.store.path(chosen!), 'auth.json'), 'utf8'),
        JSON.stringify({ account: 'acct-1-refreshed' }),
      )
      assert.ok(!keeper.retired.has(chosen!))
      assert.ok(!existsSync(home))
      const threads = g.paths.codexThreads
      assert.strictEqual(
        await readFile(join(threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), 'utf8'),
        '{"turn":1}\n{"turn":2}\n',
      )
      assert.strictEqual(
        await readFile(join(threads, 'sqlite', 'state_5.sqlite'), 'utf8'),
        'state-db-2',
      )
      // The store's WAL predates the older release's database, so it must not be replayed into it.
      assert.ok(!existsSync(join(threads, 'sqlite', 'state_5.sqlite-wal')))
      await assertNoChangeRecorded(restarted.store)
      return finished
    })
    assert.ok(steps >= 6, `only ${steps} steps`)
  })

  test('a Codex re-upgrade after a sign-out on the older release keeps its resumed threads, stopped anywhere', async (context) => {
    await everyStop(context, async (t, crash) => {
      const g = await guest(t)
      const codex = fakeCodex()
      const keeper = turnKeeper()
      const restart = (checkpoint?: (step: string) => void) => {
        const store = g.store('signin', checkpoint)
        return { store, account: new CodexAccount(store, codex.factory, { keeper: keeper.client }) }
      }
      // A home the older release signed out of before the first upgrade: never taken from.
      const ancient = join(g.paths.codexState, 'signed-out-ancient')
      await mkdir(join(ancient, 'sessions'), { recursive: true })
      await writeFile(join(ancient, 'sessions', 'rollout-ancient.jsonl'), '{"ancient":1}\n')
      await writeFile(join(ancient, 'state_5.sqlite'), 'ancient-db')
      await legacyCodexHome(g.paths.codexState, 'acct-1')
      const first = restart()
      await startCodex(g, first.store, first.account, keeper)
      await rollback(g)
      const home = join(g.paths.codexState, 'account')
      await writeFile(
        join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
        '{"turn":1}\n{"turn":2}\n',
      )
      await writeFile(join(home, 'state_5.sqlite'), 'state-db-2')
      await olderReleaseSignOut(g.paths.codexState, 'after-rollback')

      const stopped = restart(crash.checkpoint)
      const finished = await runStopped(crash, () =>
        importLegacyCodex(g.paths.codexState, g.paths.codexThreads, stopped.store, keeper.client),
      )
      const restarted = restart()
      await startCodex(g, restarted.store, restarted.account, keeper)

      // Signed out, and the signed-out home's credential never comes back.
      assert.strictEqual((await restarted.store.list()).default, null)
      const threads = g.paths.codexThreads
      assert.strictEqual(
        await readFile(join(threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), 'utf8'),
        '{"turn":1}\n{"turn":2}\n',
      )
      assert.strictEqual(
        await readFile(join(threads, 'sqlite', 'state_5.sqlite'), 'utf8'),
        'state-db-2',
      )
      assert.ok(!existsSync(join(g.paths.codexState, 'signed-out-after-rollback')))
      assert.ok(!existsSync(join(threads, 'sessions', 'rollout-ancient.jsonl')))
      assert.ok(existsSync(join(g.paths.codexState, 'kept-signed-out-ancient')))
      await assertNoChangeRecorded(restarted.store)
      return finished
    })
  })

  test("today's Codex disconnect, stopped anywhere, finishes on the next start", async (context) => {
    const steps = await everyStop(context, async (t, crash) => {
      const g = await guest(t)
      const codex = fakeCodex()
      const keeper = turnKeeper()
      const setup = g.store('signin')
      const signedIn = await setup.create(
        async (home) => writeFile(join(home, 'auth.json'), '{"signed":"in"}'),
        { checked: 'provider', modelCount: null, contentHash: 'signed-in' },
      )
      await setup.setDefault(signedIn)

      const stopped = g.store('signin', crash.checkpoint)
      const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
      const finished = await runStopped(crash, () => account.action('disconnect'))
      const restarted = g.store('signin')
      const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
      await startCodex(g, restarted, fresh, keeper)

      // Never a default the keeper has retired and so never mounts.
      assert.strictEqual((await restarted.list()).default, null)
      assert.deepEqual((await restarted.list()).versions, [])
      assert.ok(!existsSync(restarted.path(signedIn)))
      assert.ok(!keeper.retired.has(signedIn))
      await assertNoChangeRecorded(restarted)
      return finished
    })
    assert.ok(steps >= 6, `only ${steps} steps`)
  })

  for (const promote of [false, true]) {
    const flow = promote ? "today's sign-in" : 'A sign-in hold'
    test(`${flow} completing, stopped anywhere, answers the same version after a restart`, async (context) => {
      const steps = await everyStop(context, async (t, crash) => {
        const g = await guest(t)
        const codex = fakeCodex()
        const keeper = turnKeeper()
        const setup = g.store('signin')
        const stopped = g.store('signin', crash.checkpoint)
        const owner = '11111111-1111-4111-8111-111111111111'
        const otherOwner = '22222222-2222-4222-8222-222222222222'
        const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
        await account.action(
          promote ? 'start' : 'start_sign_in_hold',
          undefined,
          promote ? undefined : owner,
        )
        const staged = (await readdir(setup.directory)).filter((name) =>
          name.startsWith('.incoming-'),
        )
        assert.strictEqual(staged.length, 1)
        const reserved = staged[0]!.slice('.incoming-'.length)
        // Another sign-in is the default by the time the login completes: a hold leaves it, and
        // today's flow replaces it and removes it.
        const earlier = await setup.create(
          async (home) => writeFile(join(home, 'auth.json'), '{"signed":"earlier"}'),
          { checked: 'provider', modelCount: null, contentHash: 'earlier' },
        )
        await setup.setDefault(earlier)
        codex.state.completion = { loginId, success: true }

        let answer: Awaited<ReturnType<CodexAccount['action']>> | undefined
        const finished = await runStopped(crash, async () => {
          answer = await account.action(
            promote ? 'status' : 'poll_sign_in_hold',
            loginId,
            promote ? undefined : owner,
          )
        })
        const restarted = g.store('signin')
        const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
        await startCodex(g, restarted, fresh, keeper)

        // Every stop is after the completion was recorded, so every one answers the same version.
        const listed = await restarted.list()
        const placed = listed.versions.map((version) => version.version_id)
        assert.ok(!keeper.retired.has(listed.default!))
        if (promote) {
          assert.deepEqual(placed, [reserved])
          assert.strictEqual(listed.default, reserved)
          assert.ok(!existsSync(restarted.path(earlier)))
          assert.ok(!keeper.retired.has(earlier))
          assert.deepEqual(await fresh.action('status', loginId), { state: 'connected' })
          if (finished) {
            assert.deepEqual(answer, { state: 'connected' })
          }
        } else {
          assert.deepEqual(placed.sort(), [earlier, reserved].sort())
          assert.strictEqual(listed.default, earlier)
          const saved = listed.versions.find((version) => version.version_id === reserved)
          assert.strictEqual(saved?.owner_id, owner)
          const expected = { state: 'held', versionId: reserved }
          assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId, owner), expected)
          assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId, otherOwner), {
            state: 'expired',
          })
          if (finished) {
            assert.deepEqual(answer, expected)
          }
        }
        for (const file of await everyFile(g.root)) {
          assert.notMatch(await readFile(file, 'utf8').catch(() => ''), new RegExp(userCode))
        }
        assert.deepEqual(
          (await readdir(restarted.directory)).filter((name) => name.startsWith('.incoming-')),
          [],
        )
        await assertNoChangeRecorded(restarted)
        return finished
      })
      assert.ok(steps >= (promote ? 8 : 4), `only ${steps} steps`)
    })
  }

  test('a login recorded before its staging home was swept is placed, not answered expired', async (t) => {
    const g = await guest(t)
    const codex = fakeCodex()
    const keeper = turnKeeper()
    // Stopped right after the completion was recorded.
    const crash = crashAfter(1)
    const stopped = g.store('signin', crash.checkpoint)
    const owner = '11111111-1111-4111-8111-111111111111'
    const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
    await account.action('start_sign_in_hold', undefined, owner)
    codex.state.completion = { loginId, success: true }
    assert.strictEqual(
      await runStopped(crash, () => account.action('poll_sign_in_hold', loginId, owner)),
      false,
    )
    const recorded = (await g.store('signin').intent()).pending
    assert.strictEqual(recorded?.op, 'complete_login')

    const restarted = g.store('signin')
    // The sweep alone spares it; the finish then places it.
    await restarted.sweepIncomplete()
    const versionId = (recorded as { version_id: string }).version_id
    assert.ok(existsSync(join(restarted.directory, `.incoming-${versionId}`)))
    const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
    await startCodex(g, restarted, fresh, keeper)
    assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId, owner), {
      state: 'held',
      versionId,
    })
    assert.strictEqual(
      (await restarted.list()).versions.find((v) => v.version_id === versionId)?.owner_id,
      owner,
    )
  })

  test('a recorded sign-out a turn still holds stays recorded, reads as signed out, and the next command finishes it', async (t) => {
    const g = await guest(t)
    const codex = fakeCodex()
    const keeper = turnKeeper()
    const setup = g.store('signin')
    const held = await setup.create(
      async (home) => writeFile(join(home, 'auth.json'), '{"signed":"in"}'),
      { checked: 'provider', modelCount: null, contentHash: 'held' },
    )
    await setup.setDefault(held)
    const crash = crashAfter(1)
    const stopped = g.store('signin', crash.checkpoint)
    const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
    assert.strictEqual(await runStopped(crash, () => account.action('disconnect')), false)

    // A turn starts on the default before the process comes back.
    keeper.inUse.add(held)
    const restarted = g.store('signin')
    const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
    await startCodex(g, restarted, fresh, keeper)
    assert.strictEqual((await restarted.list()).default, held)
    assert.strictEqual(
      await readFile(join(restarted.path(held), 'auth.json'), 'utf8'),
      '{"signed":"in"}',
    )
    assert.strictEqual((await restarted.intent()).pending?.op, 'sign_out')
    // Settings shows the sign-out asked for, not a sign-in the next turn will lose.
    assert.deepEqual(await fresh.readStatus(), { state: 'signed_out', ageMs: 0, refreshing: false })
    assert.deepEqual(await fresh.action('status'), { state: 'disconnected' })
    const owner = '11111111-1111-4111-8111-111111111111'
    await expect(fresh.action('start_sign_in_hold', undefined, owner)).rejects.toThrow()

    keeper.inUse.delete(held)
    assert.strictEqual(
      (await fresh.action('start_sign_in_hold', undefined, owner)).state,
      'pending',
    )
    assert.strictEqual((await restarted.list()).default, null)
    assert.ok(!existsSync(restarted.path(held)))
    await fresh.action('cancel_sign_in_hold', loginId, owner)
  })

  test("a recorded sign-out the keeper can't answer is retried at start, which fails rather than serve it", async (t) => {
    const g = await guest(t)
    const codex = fakeCodex()
    const keeper = turnKeeper()
    const setup = g.store('signin')
    const kept = await setup.create(
      async (home) => writeFile(join(home, 'auth.json'), '{"signed":"in"}'),
      { checked: 'provider', modelCount: null, contentHash: 'kept' },
    )
    await setup.setDefault(kept)
    await setup.beginChange({ op: 'sign_out', version_id: kept })

    // Unreachable for longer than the start waits: the start fails, with the sign-out still recorded.
    keeper.state.failures = 4
    const restarted = g.store('signin')
    const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
    await expect(startCodex(g, restarted, fresh, keeper)).rejects.toThrow(/keeper_retire_closed/)
    assert.strictEqual((await restarted.intent()).pending?.op, 'sign_out')

    // Back within the retries: the sign-out finishes before the start completes.
    keeper.state.failures = 2
    const log = captureLogs(t)
    const again = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
    await startCodex(g, restarted, again, keeper)
    assert.strictEqual((await restarted.list()).default, null)
    assert.ok(!existsSync(restarted.path(kept)))
    await assertNoChangeRecorded(restarted)
    // One record when the retries start, with the keeper's error, and one when the removal finishes.
    const removal = [
      {
        event: 'credential_removal_retrying',
        error: { cause: { message: 'keeper_retire_closed' } },
      },
      { event: 'credential_removal_recovered' },
    ]
    assert.strictEqual(log.records.length, removal.length)
    for (const [index, expected] of removal.entries()) {
      assert.containSubset(log.records[index], expected)
    }
  })

  test('a recorded sign-out whose logout fails on the next start is given up, and the process still starts', async (t) => {
    const g = await guest(t)
    const codex = fakeCodex()
    const keeper = turnKeeper()
    const setup = g.store('signin')
    const kept = await setup.create(
      async (home) => writeFile(join(home, 'auth.json'), '{"signed":"in"}'),
      { checked: 'provider', modelCount: null, contentHash: 'kept' },
    )
    await setup.setDefault(kept)
    // Stopped after the keeper retired it.
    const crash = crashAfter(2)
    const stopped = g.store('signin', crash.checkpoint)
    const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
    assert.strictEqual(await runStopped(crash, () => account.action('disconnect')), false)
    assert.ok(keeper.retired.has(kept))

    codex.state.logoutFails = true
    const restarted = g.store('signin')
    const log = captureLogs(t)
    await startCodex(
      g,
      restarted,
      new CodexAccount(restarted, codex.factory, { keeper: keeper.client }),
      keeper,
    )
    // The logout's error is kept, and a given-up sign-out is not written as a recovery.
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['codex_logout_failed', 'credential_removal_given_up'],
    )
    assert.containSubset(log.records[0], {
      error: { cause: { message: 'codex_account_unavailable' } },
    })
    // The default is usable again: still chosen, signed in and no longer retired.
    assert.strictEqual((await restarted.list()).default, kept)
    assert.ok(!keeper.retired.has(kept))
    await assertNoChangeRecorded(restarted)
  })

  test("today's Claude save replacing a token, stopped anywhere, leaves no retired default and removes the replaced one", async (context) => {
    const steps = await everyStop(context, async (t, crash) => {
      const g = await guest(t)
      const keeper = turnKeeper()
      saveLegacyToken(g.paths.claudeStore, firstToken)
      await startClaude(g, g.store('token'), keeper)
      const replaced = (await g.store('token').list()).default!

      const stopped = g.store('token', crash.checkpoint)
      const run = claudeVersionRunner({
        store: stopped,
        check: async () => ({ outcome: 'unavailable' }),
        keeper: keeper.client,
      })
      const revision = legacyRevision(await stopped.list())
      const finished = await runStopped(crash, () =>
        run({ provider: 'claude', action: 'save', revision, token: olderToken }),
      )
      const restarted = g.store('token')
      await startClaude(g, restarted, keeper)

      const listed = await restarted.list()
      const chosen = listed.default!
      assert.ok(!keeper.retired.has(chosen))
      const secret = await restarted.readSecret(chosen)
      if (secret === olderToken) {
        assert.ok(!listed.versions.some((version) => version.version_id === replaced))
        assert.ok(!existsSync(restarted.path(replaced)))
      } else {
        // Stopped before the default moved: the save never answered, and nothing was removed.
        assert.strictEqual(secret, firstToken)
        assert.ok(!finished)
      }
      assert.ok(!keeper.retired.has(replaced))
      await assertNoChangeRecorded(restarted)
      return finished
    })
    assert.ok(steps >= 6, `only ${steps} steps`)
  })

  describe('an import reuses a version with the same content only once the keeper has released it', () => {
    for (const provider of ['claude', 'codex'] as const) {
      for (const reachable of [true, false]) {
        test(`${provider}, keeper ${reachable ? 'reachable' : 'unreachable'}`, async (t) => {
          const g = await guest(t)
          const keeper = turnKeeper()
          const codex = fakeCodex()
          const store = g.store(provider === 'claude' ? 'token' : 'signin')
          // A version with the legacy credential's content, which a delete stopped after retiring.
          const earlier =
            provider === 'claude'
              ? await store.createSecret({
                  secret: firstToken,
                  checked: 'imported',
                  modelCount: null,
                })
              : await store.create(
                  async (home) =>
                    writeFile(join(home, 'auth.json'), JSON.stringify({ account: 'a' })),
                  {
                    checked: 'imported',
                    modelCount: null,
                    contentHash: contentHash(JSON.stringify({ account: 'a' })),
                  },
                )
          keeper.retired.add(earlier)
          if (provider === 'claude') {
            saveLegacyToken(g.paths.claudeStore, firstToken)
          } else {
            await legacyCodexHome(g.paths.codexState, 'a')
          }
          // Retire and release fail only while unreachable; the start retries nothing here.
          keeper.state.failures = reachable ? 0 : 1
          if (provider === 'claude') {
            await startClaude(g, store, keeper)
          } else {
            const account = new CodexAccount(store, codex.factory, { keeper: keeper.client })
            await startCodex(g, store, account, keeper)
          }

          const chosen = (await store.list()).default!
          assert.ok(!keeper.retired.has(chosen))
          assert.strictEqual(chosen === earlier, reachable)
        })
      }
    }
  })

  test("round 1's rolled-back marker is read as the handoff once, then folded into store.json", async (t) => {
    const g = await guest(t)
    const store = g.store('token')
    await store.list()
    await writeFile(join(store.directory, 'rolled-back'), '2026-12-11T00:00:00.000Z')
    assert.strictEqual((await store.intent()).rolledBack, true)
    // The older release removed the token: the import records that, and the marker goes with it.
    await importLegacyClaude(g.paths.claudeStore, store)
    assert.ok(!existsSync(join(store.directory, 'rolled-back')))
    assert.deepEqual(await store.intent(), { pending: null, rolledBack: false })
  })

  test('a rollback finishes an import still recorded, so a re-upgrade never removes what the older release owns', async (t) => {
    const g = await guest(t)
    const keeper = turnKeeper()
    saveLegacyToken(g.paths.claudeStore, firstToken)
    await g.store('token').list()
    const crash = crashAfter(3)
    // Stopped after the import recorded its decision, before the legacy token was removed.
    assert.strictEqual(
      await runStopped(crash, () =>
        importLegacyClaude(g.paths.claudeStore, g.store('token', crash.checkpoint), keeper.client),
      ),
      false,
    )
    assert.strictEqual((await g.store('token').intent()).pending?.op, 'import')
    await rollback(g)
    assert.strictEqual(readClaudeToken(g.paths.claudeStore), firstToken)
    saveLegacyToken(g.paths.claudeStore, olderToken)
    const restarted = g.store('token')
    await startClaude(g, restarted, keeper)
    assert.strictEqual(await restarted.readSecret((await restarted.list()).default!), olderToken)
  })

  /**
   * Upgrades (a first one, or a re-upgrade after the older release changed the credential), stopped
   * at every step of the import, then rolled back: the older release finds the newest credential.
   */
  const rollbackCases = [
    { provider: 'claude', reupgrade: false },
    { provider: 'claude', reupgrade: true },
    { provider: 'codex', reupgrade: false },
    { provider: 'codex', reupgrade: true },
  ] as const

  for (const { provider, reupgrade } of rollbackCases) {
    const upgrade = reupgrade ? 'a re-upgrade' : 'a first upgrade'
    describe(`a ${provider} rollback after ${upgrade} stopped anywhere leaves the newest credential`, () => {
      const home = (g: Guest) => join(g.paths.codexState, 'account')
      const newest = reupgrade ? 'acct-1-refreshed' : 'acct-1'
      const arrange = async (g: Guest, keeper: Keeper) => {
        if (provider === 'claude') {
          saveLegacyToken(g.paths.claudeStore, firstToken)
        } else {
          await legacyCodexHome(g.paths.codexState, 'acct-1')
        }
        if (!reupgrade) {
          return
        }
        if (provider === 'claude') {
          await startClaude(g, g.store('token'), keeper)
          await rollback(g)
          saveLegacyToken(g.paths.claudeStore, olderToken)
          return
        }
        const store = g.store('signin')
        await startCodex(
          g,
          store,
          new CodexAccount(store, fakeCodex().factory, { keeper: keeper.client }),
          keeper,
        )
        await rollback(g)
        await writeFile(
          join(home(g), 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
          '{"turn":1}\n{"turn":2}\n',
        )
        await writeFile(join(home(g), 'auth.json'), JSON.stringify({ account: newest }))
      }
      const assertNewest = async (g: Guest) => {
        if (provider === 'claude') {
          assert.strictEqual(
            readClaudeToken(g.paths.claudeStore),
            reupgrade ? olderToken : firstToken,
          )
          return
        }
        assert.strictEqual(
          await readFile(join(home(g), 'auth.json'), 'utf8'),
          JSON.stringify({ account: newest }),
        )
        assert.strictEqual(
          await readFile(join(home(g), 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), 'utf8'),
          reupgrade ? '{"turn":1}\n{"turn":2}\n' : '{"turn":1}\n',
        )
        assert.ok(existsSync(join(home(g), 'archived_sessions', 'rollout-old.jsonl')))
        assert.strictEqual(await readFile(join(home(g), 'state_5.sqlite'), 'utf8'), 'state-db-1')
      }

      // Before the import made anything.
      test('stopped before the import started', async (t) => {
        const g = await guest(t)
        await arrange(g, turnKeeper())
        await rollback(g)
        await assertNewest(g)
      })

      test('stopped at every step of the import', async (context) => {
        const steps = await everyStop(context, async (t, crash) => {
          const g = await guest(t)
          const keeper = turnKeeper()
          await arrange(g, keeper)
          const finished = await runStopped(crash, () =>
            provider === 'claude'
              ? importLegacyClaude(
                  g.paths.claudeStore,
                  g.store('token', crash.checkpoint),
                  keeper.client,
                )
              : importLegacyCodex(
                  g.paths.codexState,
                  g.paths.codexThreads,
                  g.store('signin', crash.checkpoint),
                  keeper.client,
                ),
          )
          await rollback(g)
          await assertNewest(g)
          // And upgrading again chooses it.
          const restarted = g.store(provider === 'claude' ? 'token' : 'signin')
          if (provider === 'claude') {
            await startClaude(g, restarted, keeper)
            assert.strictEqual(
              await restarted.readSecret((await restarted.list()).default!),
              reupgrade ? olderToken : firstToken,
            )
          } else {
            const account = new CodexAccount(restarted, fakeCodex().factory, {
              keeper: keeper.client,
            })
            await startCodex(g, restarted, account, keeper)
            assert.strictEqual(
              await readFile(
                join(restarted.path((await restarted.list()).default!), 'auth.json'),
                'utf8',
              ),
              JSON.stringify({ account: newest }),
            )
          }
          return finished
        })
        assert.ok(steps >= 4, `only ${steps} steps`)
      })
    })
  }
})
