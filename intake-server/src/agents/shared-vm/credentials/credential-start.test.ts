import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  legacyCodexHome,
  legacyGuest,
  saveLegacyToken,
  secretOf,
} from '#test/support/legacy-credentials.ts'
import { prepareClaude, prepareCodex } from './credential-start.ts'

useSystemClock()

const TOKEN = 'sk-ant-oat01-start-sentinel-token'
const HALF_MADE = `.incoming-${'a1'.repeat(16)}`

describe('credential-start', () => {
  test("Claude's start sweeps a half-made version, then imports the older token", async (t) => {
    const g = await legacyGuest(t)
    await mkdir(join(g.tokens.directory, HALF_MADE), { recursive: true })
    saveLegacyToken(g.claudeStore, TOKEN)

    await prepareClaude(g, g.tokens)

    const { default: chosen } = await g.tokens.list()
    assert.strictEqual(await secretOf(g.tokens, chosen!), TOKEN)
    assert.notInclude(await readdir(g.tokens.directory), HALF_MADE)
  })

  test("Codex's start sweeps a half-made version, then imports the signed-in home", async (t) => {
    const g = await legacyGuest(t)
    await mkdir(join(g.signins.directory, HALF_MADE), { recursive: true })
    await legacyCodexHome(g.codexState)

    await prepareCodex({ codexState: g.codexState, codexThreads: g.threads }, g.signins)

    const { default: chosen, versions } = await g.signins.list()
    assert.deepEqual(
      versions.map((version) => version.version_id),
      [chosen],
    )
    assert.notInclude(await readdir(g.signins.directory), HALF_MADE)
  })

  test('a start with nothing to do changes nothing', async (t) => {
    const g = await legacyGuest(t)

    await prepareClaude(g, g.tokens)
    await prepareCodex({ codexState: g.codexState, codexThreads: g.threads }, g.signins)

    assert.deepInclude(await g.tokens.list(), { default: null, versions: [] })
    assert.deepInclude(await g.signins.list(), { default: null, versions: [] })
  })
})
