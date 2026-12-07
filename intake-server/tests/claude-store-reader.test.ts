import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'
import { credentialStore } from '#/agents/shared-vm/claude-credential.ts'
import { claudeStoreReader } from '#/agents/shared-vm/claude-store-reader.ts'

const TOKEN = 'sk-ant-oat01-storeReaderCanary0123456789'

test('the reader returns the stored token', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-store-'))
  try {
    const store = credentialStore(directory)
    store.change(store.status().revision, TOKEN)
    store.close()
    assert.equal(await claudeStoreReader(directory)(2000), TOKEN)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a read that throws is reported as failed', async () => {
  await assert.rejects(
    claudeStoreReader('/nonexistent-claude-store')(2000),
    /claude_store_read_failed/,
  )
})

test('a stalled read is abandoned at its timeout', async () => {
  const started = performance.now()
  await assert.rejects(
    claudeStoreReader('/nonexistent', 'setInterval(() => {}, 1000)')(50),
    /claude_store_read_abandoned/,
  )
  assert.ok(performance.now() - started < 1000)
})

test('a worker error after abandonment is discarded, not unhandled', async () => {
  const late = "setTimeout(() => { throw new Error('late worker error') }, 150)"
  await assert.rejects(claudeStoreReader('/nonexistent', late)(20), /claude_store_read_abandoned/)
  // An unhandled worker error would fail this test as an uncaught exception.
  await new Promise((resolve) => setTimeout(resolve, 400))
})

test('a process with a stalled read still exits, termination pending', async () => {
  const started = performance.now()
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', join(import.meta.dirname, 'fixtures', 'claude-store-stall.ts')],
    { cwd: join(import.meta.dirname, '..'), timeout: 10_000 },
  )
  assert.equal(stdout.trim(), 'claude_store_read_abandoned')
  assert.ok(performance.now() - started < 10_000)
})
