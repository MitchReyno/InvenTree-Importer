import { useSystemClock } from '#test/support/clocks.ts'
// Every multi-step credential change records its intent first (design decision 3). Each change
// here is stopped after its Nth step, for every N, then the management process "restarts": new
// store and account objects run the same start-up the process runs, and the invariants are checked.
import { assert, test, describe } from 'vitest'
import { cleanupScope, testCleanup, type TestHooks } from '@invimport/test-kit'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepareSignIns } from './credential-intent.ts'
import { VersionStore } from './credential-versions.ts'
import { CodexAccount, type AccountRpc } from './codex-login.ts'
import type { RetireClient } from './credential-command.ts'

useSystemClock()

describe('credential-intent', () => {
  const loginId = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const userCode = 'ABCD-1234'

  class Crash extends Error {}

  const owner = '11111111-1111-4111-8111-111111111111'
  const otherOwner = '22222222-2222-4222-8222-222222222222'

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
    const store = (checkpoint?: (step: string) => void) =>
      new VersionStore(join(root, 'signin'), { checkpoint })
    return { root, store }
  }

  /** A turn keeper whose retirements persist across a management restart, as its journal does. */
  function turnKeeper() {
    const retired = new Set<string>()
    const client: RetireClient = {
      retire: async (versionId) => {
        retired.add(versionId)
        return 'retired'
      },
      release: async (versionId) => {
        retired.delete(versionId)
      },
    }
    return { client, retired }
  }

  /** Codex's app-server per home: a completed login writes `auth.json`, a logout removes it. */
  function fakeCodex() {
    const state: { completion?: Record<string, unknown> } = {}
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
    assert.strictEqual(await store.pending(), null)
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

  test('a sign-in hold completing, stopped anywhere, answers the same version after a restart', async (context) => {
    const steps = await everyStop(context, async (t, crash) => {
      const g = await guest(t)
      const codex = fakeCodex()
      const keeper = turnKeeper()
      const setup = g.store()
      const stopped = g.store(crash.checkpoint)
      const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
      await account.action('start_sign_in_hold', undefined, owner)
      const staged = (await readdir(setup.directory)).filter((name) =>
        name.startsWith('.incoming-'),
      )
      assert.strictEqual(staged.length, 1)
      const reserved = staged[0]!.slice('.incoming-'.length)
      // Another sign-in is the default by the time the login completes, and the hold leaves it.
      const earlier = await setup.create(
        async (home) => writeFile(join(home, 'auth.json'), '{"signed":"earlier"}'),
        { checked: 'provider', modelCount: null },
      )
      await setup.setDefault(earlier)
      codex.state.completion = { loginId, success: true }

      let answer: Awaited<ReturnType<CodexAccount['action']>> | undefined
      const finished = await runStopped(crash, async () => {
        answer = await account.action('poll_sign_in_hold', loginId, owner)
      })
      const restarted = g.store()
      const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
      await prepareSignIns(restarted)

      // Every stop is after the completion was recorded, so every one answers the same version.
      const listed = await restarted.list()
      const placed = listed.versions.map((version) => version.version_id)
      assert.ok(!keeper.retired.has(listed.default!))
      assert.deepEqual(placed.sort(), [earlier, reserved].sort())
      assert.strictEqual(listed.default, earlier)
      const saved = listed.versions.find((version) => version.version_id === reserved)
      assert.strictEqual(saved?.owner_id, owner)
      const expected = { state: 'held' as const, versionId: reserved }
      assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId, owner), expected)
      assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId, otherOwner), {
        state: 'expired',
      })
      if (finished) {
        assert.deepEqual(answer, expected)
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
    assert.ok(steps >= 4, `only ${steps} steps`)
  })

  test('a login recorded before its staging home was swept is placed, not answered expired', async (t) => {
    const g = await guest(t)
    const codex = fakeCodex()
    const keeper = turnKeeper()
    // Stopped right after the completion was recorded.
    const crash = crashAfter(1)
    const stopped = g.store(crash.checkpoint)
    const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
    await account.action('start_sign_in_hold', undefined, owner)
    codex.state.completion = { loginId, success: true }
    assert.strictEqual(
      await runStopped(crash, () => account.action('poll_sign_in_hold', loginId, owner)),
      false,
    )
    const recorded = await g.store().pending()
    assert.strictEqual(recorded?.op, 'complete_login')

    const restarted = g.store()
    // The sweep alone spares it; the finish then places it.
    await restarted.sweepIncomplete()
    const versionId = (recorded as { version_id: string }).version_id
    assert.ok(existsSync(join(restarted.directory, `.incoming-${versionId}`)))
    const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
    await prepareSignIns(restarted)
    assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId, owner), {
      state: 'held',
      versionId,
    })
    assert.strictEqual(
      (await restarted.list()).versions.find((v) => v.version_id === versionId)?.owner_id,
      owner,
    )
  })

  test('a recorded login whose home holds no sign-in is dropped, and its poll answers expired', async (t) => {
    const g = await guest(t)
    const codex = fakeCodex()
    const { client } = turnKeeper()
    const crash = crashAfter(1)
    const account = new CodexAccount(g.store(crash.checkpoint), codex.factory, { keeper: client })
    await account.action('start_sign_in_hold', undefined, owner)
    codex.state.completion = { loginId, success: true }
    await runStopped(crash, () => account.action('poll_sign_in_hold', loginId, owner))
    const restarted = g.store()
    const { version_id } = (await restarted.pending())!
    await rm(join(restarted.directory, `.incoming-${version_id}`, 'auth.json'))

    await prepareSignIns(restarted)

    assert.deepEqual((await restarted.list()).versions, [])
    assert.deepEqual(
      (await readdir(restarted.directory)).filter((name) => name.includes(version_id)),
      [],
    )
    await assertNoChangeRecorded(restarted)
    const fresh = new CodexAccount(restarted, codex.factory, { keeper: client })
    assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId, owner), { state: 'expired' })
  })
})
