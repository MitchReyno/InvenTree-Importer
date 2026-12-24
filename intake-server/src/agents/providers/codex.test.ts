import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { CODEX_CONFIG, rejectHostCustomizations } from './codex.ts'

async function temporaryDirectory(t: { onTestFinished: (end: () => Promise<void>) => void }) {
  const path = await mkdtemp(join(tmpdir(), 'codex-home-'))
  t.onTestFinished(() => rm(path, { recursive: true, force: true }))
  return path
}

describe('codex', () => {
  test('a home with only its sign-in is accepted', async (t) => {
    const home = await temporaryDirectory(t)
    await writeFile(join(home, 'auth.json'), '{}')

    await rejectHostCustomizations(home)
  })

  test('a home that customises Codex is refused, whatever kind of file does it', async (t) => {
    for (const name of ['config.toml', 'hooks.json', 'skills', 'plugins']) {
      const home = await temporaryDirectory(t)
      await (name.includes('.') ? writeFile(join(home, name), '') : mkdir(join(home, name)))

      await expect(rejectHostCustomizations(home), name).rejects.toThrow(
        'agent_home_customizations_refused',
      )
    }
  })

  test('a home that cannot be read is not taken for an empty one', async (t) => {
    const file = join(await temporaryDirectory(t), 'home')
    await writeFile(file, '')

    await expect(rejectHostCustomizations(file)).rejects.toThrow('agent_home_unavailable')
  })

  test('Codex runs read-only, asks for nothing and has no shell or web of its own', () => {
    assert.deepInclude(CODEX_CONFIG, {
      approval_policy: 'never',
      sandbox_mode: 'read-only',
      web_search: 'disabled',
      'features.shell_tool': false,
    })
  })
})
