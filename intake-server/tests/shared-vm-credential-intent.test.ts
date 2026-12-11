// Every multi-step credential change records its intent first (design decision 3). Each change
// here is stopped after its Nth step, for every N, then the management process "restarts": new
// store and account objects run the same start-up the process runs, and the invariants are checked.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { credentialStore, readClaudeToken } from '#/agents/shared-vm/claude-credential.ts'
import { VersionStore } from '#/agents/shared-vm/credential-versions.ts'
import { importLegacyClaude, importLegacyCodex } from '#/agents/shared-vm/credential-import.ts'
import { convertForRollback } from '#/agents/shared-vm/credential-rollback.ts'
import {
  prepareClaude,
  prepareCodex,
  type CredentialProcessPaths,
} from '#/agents/shared-vm/credential-process.ts'
import { CodexAccount, type AccountRpc } from '#/agents/shared-vm/codex-login.ts'
import type { RetireClient } from '#/agents/shared-vm/credential-command.ts'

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

async function guest(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'intent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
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
      kind === 'token' ? join(paths.claudeVersions, 'token') : join(paths.codexVersions, 'signin'),
      { checkpoint },
    )
  return { root, paths, store }
}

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

/** A turn keeper whose retirements persist across a management restart, as its journal does. */
function turnKeeper() {
  const retired = new Set<string>()
  const inUse = new Set<string>()
  const client: RetireClient = {
    retire: async (versionId) => {
      if (inUse.has(versionId)) {
        return 'in_use'
      }
      retired.add(versionId)
      return 'retired'
    },
    release: async (versionId) => {
      retired.delete(versionId)
    },
  }
  return { client, retired, inUse }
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
  t: TestContext,
  scenario: (t: TestContext, crash: ReturnType<typeof crashAfter>) => Promise<boolean>,
) {
  for (let n = 1; n < 100; n++) {
    let finished = false
    let passed = false
    await t.test(`stopped after step ${n}`, async (t) => {
      finished = await scenario(t, crashAfter(n))
      passed = true
    })
    if (!passed) {
      throw new Error(`the invariants failed after a stop at step ${n}`)
    }
    if (finished) {
      return n - 1
    }
  }
  throw new Error('the change never finished')
}

/** Runs `change` armed; true when it finished before the stop. */
async function runStopped(crash: ReturnType<typeof crashAfter>, change: () => Promise<unknown>) {
  crash.hook.armed = true
  try {
    await change()
    return true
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

test('a Claude re-upgrade importing a token changed on the older release, stopped anywhere', async (t) => {
  const steps = await everyStop(t, async (t, crash) => {
    const g = await guest(t)
    saveLegacyToken(g.paths.claudeStore, firstToken)
    await prepareClaude(g.paths, g.store('token'))
    await rollback(g)
    saveLegacyToken(g.paths.claudeStore, olderToken)

    const finished = await runStopped(crash, () =>
      importLegacyClaude(g.paths.claudeStore, g.store('token', crash.checkpoint)),
    )
    const restarted = g.store('token')
    await prepareClaude(g.paths, restarted)

    // The import decided on the older release's token; its own cleanup never undid that.
    const chosen = (await restarted.list()).default
    assert.notEqual(chosen, null)
    assert.equal(await restarted.readSecret(chosen!), olderToken)
    assert.equal(readClaudeToken(g.paths.claudeStore), undefined)
    await assertNoChangeRecorded(restarted)
    return finished
  })
  assert.ok(steps >= 4, `only ${steps} steps`)
})

test('a Claude re-upgrade after the token was removed on the older release, stopped anywhere', async (t) => {
  await everyStop(t, async (t, crash) => {
    const g = await guest(t)
    saveLegacyToken(g.paths.claudeStore, firstToken)
    await prepareClaude(g.paths, g.store('token'))
    await rollback(g)
    saveLegacyToken(g.paths.claudeStore, null)

    const finished = await runStopped(crash, () =>
      importLegacyClaude(g.paths.claudeStore, g.store('token', crash.checkpoint)),
    )
    const restarted = g.store('token')
    await prepareClaude(g.paths, restarted)

    assert.equal((await restarted.list()).default, null)
    await assertNoChangeRecorded(restarted)
    return finished
  })
})

test('a Codex re-upgrade after the older release resumed a thread and refreshed its sign-in, stopped anywhere', async (t) => {
  const steps = await everyStop(t, async (t, crash) => {
    const g = await guest(t)
    const keeper = turnKeeper()
    const codex = fakeCodex()
    const restart = (checkpoint?: (step: string) => void) => {
      const store = g.store('signin', checkpoint)
      return { store, account: new CodexAccount(store, codex.factory, { keeper: keeper.client }) }
    }
    await legacyCodexHome(g.paths.codexState, 'acct-1')
    const first = restart()
    await prepareCodex(g.paths, first.store, first.account)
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
      importLegacyCodex(g.paths.codexState, g.paths.codexThreads, stopped.store),
    )
    const restarted = restart()
    await prepareCodex(g.paths, restarted.store, restarted.account)

    const chosen = (await restarted.store.list()).default
    assert.notEqual(chosen, null)
    assert.equal(
      await readFile(join(restarted.store.path(chosen!), 'auth.json'), 'utf8'),
      JSON.stringify({ account: 'acct-1-refreshed' }),
    )
    assert.ok(!keeper.retired.has(chosen!))
    assert.ok(!existsSync(home))
    const threads = g.paths.codexThreads
    assert.equal(
      await readFile(join(threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), 'utf8'),
      '{"turn":1}\n{"turn":2}\n',
    )
    assert.equal(await readFile(join(threads, 'sqlite', 'state_5.sqlite'), 'utf8'), 'state-db-2')
    // The store's WAL predates the older release's database, so it must not be replayed into it.
    assert.ok(!existsSync(join(threads, 'sqlite', 'state_5.sqlite-wal')))
    await assertNoChangeRecorded(restarted.store)
    return finished
  })
  assert.ok(steps >= 6, `only ${steps} steps`)
})

test('a Codex re-upgrade after a sign-out on the older release keeps its resumed threads, stopped anywhere', async (t) => {
  await everyStop(t, async (t, crash) => {
    const g = await guest(t)
    const codex = fakeCodex()
    const keeper = turnKeeper()
    const restart = (checkpoint?: (step: string) => void) => {
      const store = g.store('signin', checkpoint)
      return { store, account: new CodexAccount(store, codex.factory, { keeper: keeper.client }) }
    }
    await legacyCodexHome(g.paths.codexState, 'acct-1')
    const first = restart()
    await prepareCodex(g.paths, first.store, first.account)
    await rollback(g)
    const home = join(g.paths.codexState, 'account')
    await writeFile(
      join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
      '{"turn":1}\n{"turn":2}\n',
    )
    await rm(join(home, 'auth.json'))

    const stopped = restart(crash.checkpoint)
    const finished = await runStopped(crash, () =>
      importLegacyCodex(g.paths.codexState, g.paths.codexThreads, stopped.store),
    )
    const restarted = restart()
    await prepareCodex(g.paths, restarted.store, restarted.account)

    assert.equal((await restarted.store.list()).default, null)
    assert.equal(
      await readFile(
        join(g.paths.codexThreads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
        'utf8',
      ),
      '{"turn":1}\n{"turn":2}\n',
    )
    await assertNoChangeRecorded(restarted.store)
    return finished
  })
})

test("today's Codex disconnect, stopped anywhere, finishes on the next start", async (t) => {
  const steps = await everyStop(t, async (t, crash) => {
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
    await prepareCodex(
      g.paths,
      restarted,
      new CodexAccount(restarted, codex.factory, { keeper: keeper.client }),
    )

    // Never a default the keeper has retired and so never mounts.
    assert.equal((await restarted.list()).default, null)
    assert.deepEqual((await restarted.list()).versions, [])
    assert.ok(!existsSync(restarted.path(signedIn)))
    await assertNoChangeRecorded(restarted)
    return finished
  })
  assert.ok(steps >= 6, `only ${steps} steps`)
})

for (const promote of [false, true]) {
  const flow = promote ? "today's sign-in" : 'A sign-in hold'
  test(`${flow} completing, stopped anywhere, answers the same version after a restart`, async (t) => {
    await everyStop(t, async (t, crash) => {
      const g = await guest(t)
      const codex = fakeCodex()
      const keeper = turnKeeper()
      const stopped = g.store('signin', crash.checkpoint)
      const account = new CodexAccount(stopped, codex.factory, { keeper: keeper.client })
      await account.action(promote ? 'start' : 'start_sign_in_hold')
      codex.state.completion = { loginId, success: true }

      let answer: Awaited<ReturnType<CodexAccount['action']>> | undefined
      const finished = await runStopped(crash, async () => {
        answer = await account.action(promote ? 'status' : 'poll_sign_in_hold', loginId)
      })
      const restarted = g.store('signin')
      const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
      await prepareCodex(g.paths, restarted, fresh)

      const listed = await restarted.list()
      const placed = listed.versions.map((version) => version.version_id)
      assert.ok(placed.length <= 1)
      if (promote) {
        // A placed sign-in is the default; the retried poll names the login it completed.
        assert.equal(listed.default, placed[0] ?? null)
        if (placed.length === 1) {
          assert.deepEqual(await fresh.action('status', loginId), { state: 'connected' })
        }
      } else {
        // A placed hold is never the default, and a retried poll names it.
        assert.equal(listed.default, null)
        const expected =
          placed.length === 1 ? { state: 'held', versionId: placed[0] } : { state: 'expired' }
        assert.deepEqual(await fresh.action('poll_sign_in_hold', loginId), expected)
        if (finished) {
          assert.deepEqual(answer, expected)
        }
      }
      if (finished) {
        assert.equal(placed.length, 1)
      }
      for (const file of await everyFile(g.root)) {
        assert.doesNotMatch(await readFile(file, 'utf8').catch(() => ''), new RegExp(userCode))
      }
      assert.deepEqual(
        (await readdir(restarted.directory)).filter((name) => name.startsWith('.incoming-')),
        [],
      )
      await assertNoChangeRecorded(restarted)
      return finished
    })
  })
}

test('a recorded sign-out a turn still holds stays recorded, and the next command finishes it', async (t) => {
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
  assert.equal(await runStopped(crash, () => account.action('disconnect')), false)

  // A turn starts on the default before the process comes back.
  keeper.inUse.add(held)
  const restarted = g.store('signin')
  const fresh = new CodexAccount(restarted, codex.factory, { keeper: keeper.client })
  await prepareCodex(g.paths, restarted, fresh)
  assert.equal((await restarted.list()).default, held)
  assert.equal(await readFile(join(restarted.path(held), 'auth.json'), 'utf8'), '{"signed":"in"}')
  assert.equal((await restarted.intent()).pending?.op, 'sign_out')
  await assert.rejects(fresh.action('start_sign_in_hold'))

  keeper.inUse.delete(held)
  assert.equal((await fresh.action('start_sign_in_hold')).state, 'pending')
  assert.equal((await restarted.list()).default, null)
  assert.ok(!existsSync(restarted.path(held)))
  await fresh.action('cancel_sign_in_hold', loginId)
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
  assert.equal(await runStopped(crash, () => account.action('disconnect')), false)
  assert.ok(keeper.retired.has(kept))

  codex.state.logoutFails = true
  const restarted = g.store('signin')
  await prepareCodex(
    g.paths,
    restarted,
    new CodexAccount(restarted, codex.factory, { keeper: keeper.client }),
  )
  // The default is usable again: still chosen, signed in and no longer retired.
  assert.equal((await restarted.list()).default, kept)
  assert.ok(!keeper.retired.has(kept))
  await assertNoChangeRecorded(restarted)
})

test("round 1's rolled-back marker is read as the handoff once, then folded into store.json", async (t) => {
  const g = await guest(t)
  const store = g.store('token')
  await store.list()
  await writeFile(join(store.directory, 'rolled-back'), '2026-12-11T00:00:00.000Z')
  assert.equal((await store.intent()).rolledBack, true)
  // The older release removed the token: the import records that, and the marker goes with it.
  await importLegacyClaude(g.paths.claudeStore, store)
  assert.ok(!existsSync(join(store.directory, 'rolled-back')))
  assert.deepEqual(await store.intent(), { pending: null, rolledBack: false })
})

test('a rollback drops an import still recorded, so a re-upgrade never removes what the older release owns', async (t) => {
  const g = await guest(t)
  saveLegacyToken(g.paths.claudeStore, firstToken)
  await g.store('token').list()
  const crash = crashAfter(3)
  // Stopped after the import recorded its decision, before the legacy token was removed.
  assert.equal(
    await runStopped(crash, () =>
      importLegacyClaude(g.paths.claudeStore, g.store('token', crash.checkpoint)),
    ),
    false,
  )
  assert.equal((await g.store('token').intent()).pending?.op, 'import')
  await rollback(g)
  saveLegacyToken(g.paths.claudeStore, olderToken)
  const restarted = g.store('token')
  await prepareClaude(g.paths, restarted)
  assert.equal(await restarted.readSecret((await restarted.list()).default!), olderToken)
})
