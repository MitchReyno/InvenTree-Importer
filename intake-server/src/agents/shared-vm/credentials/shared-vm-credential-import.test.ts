import { useSystemClock } from '#test/support/clocks.ts'
import { test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { credentialStore, readClaudeToken } from './claude-credential.ts'
import { VersionStore } from './credential-versions.ts'
import { importLegacyClaude, importLegacyCodex, moveFile } from './credential-import.ts'
import { convertForRollback } from './credential-rollback.ts'
import type { RetireClient } from './credential-command.ts'

useSystemClock()

describe('shared-vm-credential-import', () => {
  const token = 'sk-ant-oat01-import-sentinel-token'
  const changed = 'sk-ant-oat01-import-changed-on-older'

  async function guest(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'import-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const claudeStore = join(root, 'claude-store')
    const codexState = join(root, 'codex-state')
    const threads = join(root, 'codex-threads', 'subscription')
    await mkdir(claudeStore)
    await mkdir(codexState)
    return {
      root,
      claudeStore,
      codexState,
      threads,
      tokens: new VersionStore(join(root, 'claude-versions', 'token')),
      signins: new VersionStore(join(root, 'codex-versions', 'signin')),
    }
  }

  /** Today's Claude store with `secret` saved, as the older image writes it. */
  function saveLegacyToken(directory: string, secret: string | null) {
    const store = credentialStore(directory)
    try {
      store.change(store.status().revision, secret)
    } finally {
      store.close()
    }
  }

  async function secretOf(store: VersionStore, versionId: string) {
    return readFile(join(store.path(versionId), 'secret'), 'utf8')
  }

  /** Today's signed-in Codex home, with a thread and its state database, as Codex 0.166.0 keeps them. */
  async function legacyCodexHome(codexState: string, account = 'acct-1') {
    const home = join(codexState, 'account')
    await mkdir(join(home, 'sessions', '2026', '12', '10'), { recursive: true })
    await writeFile(join(home, 'auth.json'), JSON.stringify({ account }))
    await writeFile(join(home, 'config.toml'), 'model = "gpt-test"\n')
    await writeFile(
      join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
      '{"thread":"a"}\n',
    )
    await mkdir(join(home, 'archived_sessions'))
    await writeFile(join(home, 'archived_sessions', 'rollout-old.jsonl'), '{"thread":"old"}\n')
    await writeFile(join(home, 'state_5.sqlite'), 'state-db')
    await writeFile(join(home, 'state_5.sqlite-wal'), 'state-wal')
    return home
  }

  test('a legacy Claude token becomes the default version, and only then leaves the old store', async (t) => {
    const g = await guest(t)
    saveLegacyToken(g.claudeStore, token)
    assert.equal(await importLegacyClaude(g.claudeStore, g.tokens), 'imported')
    const listed = await g.tokens.list()
    assert.equal(listed.versions.length, 1)
    assert.equal(listed.default, listed.versions[0]!.version_id)
    assert.equal(listed.versions[0]!.checked, 'imported')
    assert.equal(await secretOf(g.tokens, listed.default!), token)
    assert.equal(readClaudeToken(g.claudeStore), undefined)
    // Nothing left to import.
    assert.equal(await importLegacyClaude(g.claudeStore, g.tokens), 'nothing')
    assert.equal((await g.tokens.list()).versions.length, 1)
  })

  test('an import interrupted after its version was made finds the same version next start, released', async (t) => {
    const g = await guest(t)
    saveLegacyToken(g.claudeStore, token)
    // As if the last start made the version, then stopped before moving the default.
    const made = await g.tokens.createSecret({
      secret: token,
      checked: 'imported',
      modelCount: null,
    })
    const released: string[] = []
    const keeper: RetireClient = {
      retire: async () => 'retired',
      release: async (versionId) => {
        released.push(versionId)
      },
    }
    assert.equal(await importLegacyClaude(g.claudeStore, g.tokens, keeper), 'imported')
    assert.deepEqual(released, [made])
    const listed = await g.tokens.list()
    assert.equal(listed.versions.length, 1)
    assert.equal(listed.default, made)
    assert.equal(readClaudeToken(g.claudeStore), undefined)
  })

  test('upgrade, rollback, a token changed on the older release, then upgrade imports it as the default', async (t) => {
    const g = await guest(t)
    saveLegacyToken(g.claudeStore, token)
    await importLegacyClaude(g.claudeStore, g.tokens)
    const first = (await g.tokens.list()).default
    await convertForRollback({
      claudeStore: g.claudeStore,
      codexState: g.codexState,
      threads: g.threads,
      tokens: g.tokens,
      signins: g.signins,
    })
    assert.equal(readClaudeToken(g.claudeStore), token)
    // The older release changes the token, then the guest is upgraded again.
    saveLegacyToken(g.claudeStore, changed)
    await importLegacyClaude(g.claudeStore, g.tokens)
    const listed = await g.tokens.list()
    assert.notEqual(listed.default, first)
    assert.equal(await secretOf(g.tokens, listed.default!), changed)
    assert.equal(readClaudeToken(g.claudeStore), undefined)
  })

  test('a legacy Codex sign-in becomes the default version, with its threads moved out first', async (t) => {
    const g = await guest(t)
    await legacyCodexHome(g.codexState)
    assert.equal(await importLegacyCodex(g.codexState, g.threads, g.signins), 'imported')
    const listed = await g.signins.list()
    assert.equal(listed.versions.length, 1)
    const home = g.signins.path(listed.default!)
    assert.equal(
      await readFile(join(home, 'auth.json'), 'utf8'),
      JSON.stringify({ account: 'acct-1' }),
    )
    assert.equal(await readFile(join(home, 'config.toml'), 'utf8'), 'model = "gpt-test"\n')
    // Threads and the state database live in the thread store, never in the version.
    assert.deepEqual((await readdir(home)).sort(), ['auth.json', 'config.toml'])
    assert.equal(
      await readFile(join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), 'utf8'),
      '{"thread":"a"}\n',
    )
    assert.ok(await stat(join(g.threads, 'archived_sessions', 'rollout-old.jsonl')))
    assert.equal(await readFile(join(g.threads, 'sqlite', 'state_5.sqlite'), 'utf8'), 'state-db')
    assert.equal(
      await readFile(join(g.threads, 'sqlite', 'state_5.sqlite-wal'), 'utf8'),
      'state-wal',
    )
    await assert.rejects(stat(join(g.codexState, 'account')))
    assert.equal(await importLegacyCodex(g.codexState, g.threads, g.signins), 'nothing')
  })

  test('a Codex import interrupted after moving threads skips what is already moved', async (t) => {
    const g = await guest(t)
    const home = await legacyCodexHome(g.codexState)
    // The last start moved this thread already, then stopped.
    await mkdir(join(g.threads, 'sessions', '2026', '12', '10'), { recursive: true })
    await writeFile(
      join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
      '{"thread":"a"}\n',
    )
    await rm(join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'))
    assert.equal(await importLegacyCodex(g.codexState, g.threads, g.signins), 'imported')
    assert.equal((await g.signins.list()).versions.length, 1)
    assert.ok(await stat(join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl')))
  })

  test('the rollback conversion rebuilds the layout the older image reads, threads included', async (t) => {
    const g = await guest(t)
    saveLegacyToken(g.claudeStore, token)
    await legacyCodexHome(g.codexState)
    await importLegacyClaude(g.claudeStore, g.tokens)
    await importLegacyCodex(g.codexState, g.threads, g.signins)
    await convertForRollback({
      claudeStore: g.claudeStore,
      codexState: g.codexState,
      threads: g.threads,
      tokens: g.tokens,
      signins: g.signins,
    })
    assert.equal(readClaudeToken(g.claudeStore), token)
    const home = join(g.codexState, 'account')
    assert.equal(
      await readFile(join(home, 'auth.json'), 'utf8'),
      JSON.stringify({ account: 'acct-1' }),
    )
    assert.ok(await stat(join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl')))
    assert.ok(await stat(join(home, 'archived_sessions', 'rollout-old.jsonl')))
    assert.equal(await readFile(join(home, 'state_5.sqlite'), 'utf8'), 'state-db')
  })

  test('a rollback with no default leaves no token and no sign-in for the older image', async (t) => {
    const g = await guest(t)
    saveLegacyToken(g.claudeStore, token)
    await importLegacyClaude(g.claudeStore, g.tokens)
    await g.tokens.setDefault(null)
    await mkdir(join(g.codexState, 'account'))
    await convertForRollback({
      claudeStore: g.claudeStore,
      codexState: g.codexState,
      threads: g.threads,
      tokens: g.tokens,
      signins: g.signins,
    })
    assert.equal(readClaudeToken(g.claudeStore), undefined)
    await assert.rejects(stat(join(g.codexState, 'account')))
  })

  test('a file moved between two mounts is copied, then its original removed', async (t) => {
    const g = await guest(t)
    const from = join(g.root, 'from.jsonl')
    const to = join(g.root, 'to.jsonl')
    await writeFile(from, '{"thread":"a"}\n')
    // As the kernel answers a rename from the legacy home's mount to the thread store's.
    const acrossMounts = async () => {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
    }
    await moveFile(from, to, acrossMounts)
    assert.equal(await readFile(to, 'utf8'), '{"thread":"a"}\n')
    await assert.rejects(stat(from))
    // Any other failure is not swallowed.
    await writeFile(from, 'x')
    const denied = async () => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    }
    await assert.rejects(moveFile(from, join(g.root, 'other'), denied), /EACCES/)
  })

  test('after a rollback, a sign-out made on the older release survives the re-upgrade, for both', async (t) => {
    const g = await guest(t)
    saveLegacyToken(g.claudeStore, token)
    await legacyCodexHome(g.codexState)
    await importLegacyClaude(g.claudeStore, g.tokens)
    await importLegacyCodex(g.codexState, g.threads, g.signins)
    await convertForRollback({
      claudeStore: g.claudeStore,
      codexState: g.codexState,
      threads: g.threads,
      tokens: g.tokens,
      signins: g.signins,
    })
    // The older release removes the token and signs Codex out, which renames its home.
    saveLegacyToken(g.claudeStore, null)
    await rename(join(g.codexState, 'account'), join(g.codexState, 'signed-out-older'))
    assert.equal(await importLegacyClaude(g.claudeStore, g.tokens), 'nothing')
    assert.equal(await importLegacyCodex(g.codexState, g.threads, g.signins), 'nothing')
    assert.equal((await g.tokens.list()).default, null)
    assert.equal((await g.signins.list()).default, null)
    // Its threads are kept, and the signed-out home goes.
    assert.ok(await stat(join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl')))
    await assert.rejects(stat(join(g.codexState, 'signed-out-older')))
    // The handoff ends: a later start with nothing legacy changes nothing more.
    assert.equal((await g.tokens.intent()).rolledBack, false)
    assert.equal((await g.signins.intent()).rolledBack, false)
  })

  test('without a rollback, missing legacy material leaves the default alone', async (t) => {
    const g = await guest(t)
    saveLegacyToken(g.claudeStore, token)
    await importLegacyClaude(g.claudeStore, g.tokens)
    const chosen = (await g.tokens.list()).default
    assert.equal(await importLegacyClaude(g.claudeStore, g.tokens), 'nothing')
    assert.equal((await g.tokens.list()).default, chosen)
  })
})
