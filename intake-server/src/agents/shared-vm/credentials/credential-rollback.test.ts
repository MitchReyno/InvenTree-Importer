import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { legacyCodexHome, legacyGuest, saveLegacyToken } from '#test/support/legacy-credentials.ts'
import { readClaudeToken } from './claude-credential.ts'
import { importLegacyClaude, importLegacyCodex } from './credential-import.ts'
import { convertForRollback } from './credential-rollback.ts'

useSystemClock()

describe('credential-rollback', () => {
  const token = 'sk-ant-oat01-rollback-sentinel-token'

  test('the rollback conversion rebuilds the layout the older image reads, threads included', async (t) => {
    const g = await legacyGuest(t)
    saveLegacyToken(g.claudeStore, token)
    await legacyCodexHome(g.codexState)
    await importLegacyClaude(g.claudeStore, g.tokens)
    await importLegacyCodex(g.codexState, g.threads, g.signins)
    await convertForRollback(g)
    assert.strictEqual(readClaudeToken(g.claudeStore), token)
    const home = join(g.codexState, 'account')
    assert.strictEqual(
      await readFile(join(home, 'auth.json'), 'utf8'),
      JSON.stringify({ account: 'acct-1' }),
    )
    assert.ok(await stat(join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl')))
    assert.ok(await stat(join(home, 'archived_sessions', 'rollout-old.jsonl')))
    assert.strictEqual(await readFile(join(home, 'state_5.sqlite'), 'utf8'), 'state-db')
  })

  test('a rollback with no default leaves no token and no sign-in for the older image', async (t) => {
    const g = await legacyGuest(t)
    saveLegacyToken(g.claudeStore, token)
    await importLegacyClaude(g.claudeStore, g.tokens)
    await g.tokens.setDefault(null)
    await mkdir(join(g.codexState, 'account'))
    await convertForRollback(g)
    assert.strictEqual(readClaudeToken(g.claudeStore), undefined)
    await expect(stat(join(g.codexState, 'account'))).rejects.toThrow()
  })

  test('the versions the server chose go back, not the defaults', async (t) => {
    const g = await legacyGuest(t)
    const facts = { checked: 'provider', modelCount: null } as const
    const chosen = await g.tokens.createSecret({ secret: token, ...facts })
    await g.tokens.setDefault(await g.tokens.createSecret({ secret: `${token}-other`, ...facts }))
    const home = await g.signins.create(
      (path) => writeFile(join(path, 'auth.json'), '{"account":"default"}'),
      { ...facts, contentHash: 'default' },
    )
    await g.signins.setDefault(home)

    // A null choice is signed out, whatever the default is.
    await convertForRollback(g, { claude: chosen, codex: null })

    assert.strictEqual(readClaudeToken(g.claudeStore), token)
    await expect(stat(join(g.codexState, 'account'))).rejects.toThrow('ENOENT')
    assert.isTrue((await g.tokens.intent()).rolledBack)
    assert.isTrue((await g.signins.intent()).rolledBack)
  })
})
