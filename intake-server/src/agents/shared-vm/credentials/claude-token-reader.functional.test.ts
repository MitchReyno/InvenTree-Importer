import { assert, expect, test, describe } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'
import { claudeTokenReader } from './claude-token-reader.ts'
import { FIXTURES, PACKAGE_ROOT } from '#test/support/paths.ts'
import { useSystemClock } from '#test/support/clocks.ts'

useSystemClock()

describe('claude-token-reader', () => {
  const TOKEN = 'sk-ant-oat01-storeReaderCanary0123456789'

  test("the reader returns the mounted version's token", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'claude-token-'))
    try {
      await writeFile(join(directory, 'secret'), TOKEN, { mode: 0o600 })
      assert.strictEqual(await claudeTokenReader(directory)(2000), TOKEN)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test('a read that throws is reported as failed', async () => {
    await expect(claudeTokenReader('/nonexistent-claude-store')(2000)).rejects.toThrow(
      /claude_token_read_failed/,
    )
  })

  test('a stalled read is abandoned at its timeout', async () => {
    const started = performance.now()
    await expect(
      claudeTokenReader('/nonexistent', 'setInterval(() => {}, 1000)')(50),
    ).rejects.toThrow(/claude_token_read_abandoned/)
    assert.ok(performance.now() - started < 1000)
  })

  test('a process with a stalled read still exits, termination pending', async () => {
    const started = performance.now()
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', join(FIXTURES, 'claude-store-stall.ts')],
      { cwd: PACKAGE_ROOT, timeout: 10_000 },
    )
    assert.strictEqual(stdout.trim(), 'claude_token_read_abandoned')
    assert.ok(performance.now() - started < 10_000)
  })
})
