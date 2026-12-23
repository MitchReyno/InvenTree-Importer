import { useSystemClock } from '#test/support/clocks.ts'
import {
  legacyCodexHome,
  legacyGuest,
  saveLegacyToken,
  secretOf,
} from '#test/support/legacy-credentials.ts'
import { assert, expect, test, describe } from 'vitest'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readClaudeToken } from './claude-credential.ts'
import { importLegacyClaude, importLegacyCodex, moveFile } from './credential-import.ts'
import { convertForRollback } from './credential-rollback.ts'
import type { RetireClient } from './credential-command.ts'

useSystemClock()

describe('credential-import', () => {
  const token = 'sk-ant-oat01-import-sentinel-token'
  const changed = 'sk-ant-oat01-import-changed-on-older'

  test('a legacy Claude token becomes the default version, and only then leaves the old store', async (t) => {
    const g = await legacyGuest(t)
    saveLegacyToken(g.claudeStore, token)
    assert.strictEqual(await importLegacyClaude(g.claudeStore, g.tokens), 'imported')
    const listed = await g.tokens.list()
    assert.strictEqual(listed.versions.length, 1)
    assert.strictEqual(listed.default, listed.versions[0]!.version_id)
    assert.strictEqual(listed.versions[0]!.checked, 'imported')
    assert.strictEqual(await secretOf(g.tokens, listed.default!), token)
    assert.strictEqual(readClaudeToken(g.claudeStore), undefined)
    // Nothing left to import.
    assert.strictEqual(await importLegacyClaude(g.claudeStore, g.tokens), 'nothing')
    assert.strictEqual((await g.tokens.list()).versions.length, 1)
  })

  test('an import interrupted after its version was made finds the same version next start, released', async (t) => {
    const g = await legacyGuest(t)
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
    assert.strictEqual(await importLegacyClaude(g.claudeStore, g.tokens, keeper), 'imported')
    assert.deepEqual(released, [made])
    const listed = await g.tokens.list()
    assert.strictEqual(listed.versions.length, 1)
    assert.strictEqual(listed.default, made)
    assert.strictEqual(readClaudeToken(g.claudeStore), undefined)
  })

  test('upgrade, rollback, a token changed on the older release, then upgrade imports it as the default', async (t) => {
    const g = await legacyGuest(t)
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
    assert.strictEqual(readClaudeToken(g.claudeStore), token)
    // The older release changes the token, then the guest is upgraded again.
    saveLegacyToken(g.claudeStore, changed)
    await importLegacyClaude(g.claudeStore, g.tokens)
    const listed = await g.tokens.list()
    assert.notStrictEqual(listed.default, first)
    assert.strictEqual(await secretOf(g.tokens, listed.default!), changed)
    assert.strictEqual(readClaudeToken(g.claudeStore), undefined)
  })

  test('a legacy Codex sign-in becomes the default version, with its threads moved out first', async (t) => {
    const g = await legacyGuest(t)
    await legacyCodexHome(g.codexState)
    assert.strictEqual(await importLegacyCodex(g.codexState, g.threads, g.signins), 'imported')
    const listed = await g.signins.list()
    assert.strictEqual(listed.versions.length, 1)
    const home = g.signins.path(listed.default!)
    assert.strictEqual(
      await readFile(join(home, 'auth.json'), 'utf8'),
      JSON.stringify({ account: 'acct-1' }),
    )
    assert.strictEqual(await readFile(join(home, 'config.toml'), 'utf8'), 'model = "gpt-test"\n')
    // Threads and the state database live in the thread store, never in the version.
    assert.deepEqual((await readdir(home)).sort(), ['auth.json', 'config.toml'])
    assert.strictEqual(
      await readFile(join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), 'utf8'),
      '{"thread":"a"}\n',
    )
    assert.ok(await stat(join(g.threads, 'archived_sessions', 'rollout-old.jsonl')))
    assert.strictEqual(
      await readFile(join(g.threads, 'sqlite', 'state_5.sqlite'), 'utf8'),
      'state-db',
    )
    assert.strictEqual(
      await readFile(join(g.threads, 'sqlite', 'state_5.sqlite-wal'), 'utf8'),
      'state-wal',
    )
    await expect(stat(join(g.codexState, 'account'))).rejects.toThrow()
    assert.strictEqual(await importLegacyCodex(g.codexState, g.threads, g.signins), 'nothing')
  })

  test('a Codex import interrupted after moving threads skips what is already moved', async (t) => {
    const g = await legacyGuest(t)
    const home = await legacyCodexHome(g.codexState)
    // The last start moved this thread already, then stopped.
    await mkdir(join(g.threads, 'sessions', '2026', '12', '10'), { recursive: true })
    await writeFile(
      join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'),
      '{"thread":"a"}\n',
    )
    await rm(join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'))
    assert.strictEqual(await importLegacyCodex(g.codexState, g.threads, g.signins), 'imported')
    assert.strictEqual((await g.signins.list()).versions.length, 1)
    assert.ok(await stat(join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl')))
  })

  test('a file moved between two mounts is copied, then its original removed', async (t) => {
    const g = await legacyGuest(t)
    const from = join(g.root, 'from.jsonl')
    const to = join(g.root, 'to.jsonl')
    await writeFile(from, '{"thread":"a"}\n')
    // As the kernel answers a rename from the legacy home's mount to the thread store's.
    const acrossMounts = async () => {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
    }
    await moveFile(from, to, acrossMounts)
    assert.strictEqual(await readFile(to, 'utf8'), '{"thread":"a"}\n')
    await expect(stat(from)).rejects.toThrow()
    // Any other failure is not swallowed.
    await writeFile(from, 'x')
    const denied = async () => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    }
    await expect(moveFile(from, join(g.root, 'other'), denied)).rejects.toThrow(/EACCES/)
  })

  test('after a rollback, a sign-out made on the older release survives the re-upgrade, for both', async (t) => {
    const g = await legacyGuest(t)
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
    assert.strictEqual(await importLegacyClaude(g.claudeStore, g.tokens), 'nothing')
    assert.strictEqual(await importLegacyCodex(g.codexState, g.threads, g.signins), 'nothing')
    assert.strictEqual((await g.tokens.list()).default, null)
    assert.strictEqual((await g.signins.list()).default, null)
    // Its threads are kept, and the signed-out home goes.
    assert.ok(await stat(join(g.threads, 'sessions', '2026', '12', '10', 'rollout-a.jsonl')))
    await expect(stat(join(g.codexState, 'signed-out-older'))).rejects.toThrow()
    // The handoff ends: a later start with nothing legacy changes nothing more.
    assert.strictEqual((await g.tokens.intent()).rolledBack, false)
    assert.strictEqual((await g.signins.intent()).rolledBack, false)
  })

  test('without a rollback, missing legacy material leaves the default alone', async (t) => {
    const g = await legacyGuest(t)
    saveLegacyToken(g.claudeStore, token)
    await importLegacyClaude(g.claudeStore, g.tokens)
    const chosen = (await g.tokens.list()).default
    assert.strictEqual(await importLegacyClaude(g.claudeStore, g.tokens), 'nothing')
    assert.strictEqual((await g.tokens.list()).default, chosen)
  })
})
