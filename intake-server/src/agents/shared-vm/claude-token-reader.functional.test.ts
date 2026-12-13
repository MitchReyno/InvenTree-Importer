import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'
import type { Worker } from 'node:worker_threads'
import { claudeTokenReader } from '#/agents/shared-vm/claude-token-reader.ts'
import { FIXTURES, PACKAGE_ROOT } from '#test/support/paths.ts'
import { describe } from 'node:test'

describe('claude-token-reader', () => {
  const TOKEN = 'sk-ant-oat01-storeReaderCanary0123456789'

  test("the reader returns the mounted version's token", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'claude-token-'))
    try {
      await writeFile(join(directory, 'secret'), TOKEN, { mode: 0o600 })
      assert.equal(await claudeTokenReader(directory)(2000), TOKEN)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test('a read that throws is reported as failed', async () => {
    await assert.rejects(
      claudeTokenReader('/nonexistent-claude-store')(2000),
      /claude_token_read_failed/,
    )
  })

  test('a stalled read is abandoned at its timeout', async () => {
    const started = performance.now()
    await assert.rejects(
      claudeTokenReader('/nonexistent', 'setInterval(() => {}, 1000)')(50),
      /claude_token_read_abandoned/,
    )
    assert.ok(performance.now() - started < 1000)
  })

  /** A stand-in worker that records what the reader did to it and lets the test drive it. */
  function fakeWorker() {
    const calls: string[] = []
    const worker = Object.assign(new EventEmitter(), {
      unref: () => calls.push(`unref after ${worker.listenerCount('message')} message listeners`),
      terminate: () => {
        calls.push('terminate')
        return Promise.resolve(1)
      },
    })
    return { worker, calls, spawn: () => worker as unknown as Worker }
  }

  test('a worker error after abandonment is discarded, not unhandled', async () => {
    const { worker, calls, spawn } = fakeWorker()
    await assert.rejects(
      claudeTokenReader('/unused', 'unused', spawn)(10),
      /claude_token_read_abandoned/,
    )
    // An 'error' event with no listener would throw here.
    worker.emit('error', new Error('late worker error'))
    worker.emit('exit', 1)
    assert.deepEqual(calls, [
      'unref after 1 message listeners',
      'terminate',
      'unref after 0 message listeners',
    ])
  })

  test('a discard cancels the read at once', async () => {
    const { calls, spawn } = fakeWorker()
    const discard = new AbortController()
    const reading = claudeTokenReader('/unused', 'unused', spawn)(60_000, discard.signal)
    discard.abort()
    await assert.rejects(reading, /claude_token_read_abandoned/)
    assert.ok(calls.includes('terminate'))
    const already = claudeTokenReader('/unused', 'unused', spawn)(60_000, discard.signal)
    await assert.rejects(already, /claude_token_read_abandoned/)
  })

  test('a process with a stalled read still exits, termination pending', async () => {
    const started = performance.now()
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', join(FIXTURES, 'claude-store-stall.ts')],
      { cwd: PACKAGE_ROOT, timeout: 10_000 },
    )
    assert.equal(stdout.trim(), 'claude_token_read_abandoned')
    assert.ok(performance.now() - started < 10_000)
  })
})
