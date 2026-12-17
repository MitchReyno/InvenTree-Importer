import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keepClaudeTranscripts } from '#/agents/shared-vm/claude-transcripts.ts'

useSystemClock()

describe('claude-transcripts', () => {
  /** A guest's kept state root, and a fresh turn container's home with its empty `~/.claude`. */
  async function guest(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'claude-transcripts-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const stateRoot = join(root, 'sessions', 'provider')
    const home = join(root, 'home')
    await mkdir(join(home, '.claude'), { recursive: true })
    return { root, stateRoot, home }
  }

  test("a transcript one turn writes is there for the next turn's container", async (t) => {
    const { stateRoot, home } = await guest(t)
    await keepClaudeTranscripts(stateRoot, home)
    const written = join(home, '.claude', 'projects', '-home-node-sessions-l', 's.jsonl')
    await mkdir(join(home, '.claude', 'projects', '-home-node-sessions-l'))
    await writeFile(written, '{"type":"user"}\n')

    // The next turn runs in a new container, whose `~/.claude` starts empty.
    await rm(join(home, '.claude'), { recursive: true })
    await mkdir(join(home, '.claude'))
    await keepClaudeTranscripts(stateRoot, home)

    assert.strictEqual(await readFile(written, 'utf8'), '{"type":"user"}\n')
    const kept = await lstat(join(stateRoot, 'claude-projects'))
    assert.strictEqual(kept.mode & 0o777, 0o700)
  })

  test('a projects folder already linked to the kept folder is left as it is', async (t) => {
    const { stateRoot, home } = await guest(t)
    await keepClaudeTranscripts(stateRoot, home)
    await keepClaudeTranscripts(stateRoot, home)
    assert.strictEqual(
      await readlink(join(home, '.claude', 'projects')),
      join(stateRoot, 'claude-projects'),
    )
  })

  test('a projects folder that is not the link is refused rather than used', async (t) => {
    const { root, stateRoot, home } = await guest(t)
    await mkdir(join(home, '.claude', 'projects'))
    await expect(keepClaudeTranscripts(stateRoot, home)).rejects.toThrow(
      /claude_transcripts_unavailable/,
    )

    await rm(join(home, '.claude', 'projects'), { recursive: true })
    await symlink(join(root, 'elsewhere'), join(home, '.claude', 'projects'))
    await expect(keepClaudeTranscripts(stateRoot, home)).rejects.toThrow(
      /claude_transcripts_unavailable/,
    )
  })
})
