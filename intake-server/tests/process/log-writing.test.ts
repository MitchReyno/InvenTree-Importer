import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const CHILD = fileURLToPath(new URL('../fixtures/log-child.ts', import.meta.url))
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
/** How long the reader stops reading, long enough for the child's pipe to fill and stay full. */
const PAUSE_MS = 3000
/** Records in a large run: far more than a pipe holds, so the child must wait for its reader. */
const LARGE_RECORDS = 30

/** Runs the child; with `pauseMs`, stderr is not read until that long after it starts. */
async function run(mode: string, pauseMs = 0) {
  const child = spawn(process.execPath, ['--import', 'tsx', CHILD, mode, String(LARGE_RECORDS)], {
    cwd: ROOT,
    env: { PATH: process.env.PATH },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const chunks: Buffer[] = []
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve))
  child.stderr.pause()
  if (pauseMs > 0) {
    await delay(pauseMs)
  }
  child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk))
  child.stderr.resume()
  const code = await exited
  return { code, text: Buffer.concat(chunks).toString('utf8') }
}

function records(text: string) {
  return text
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

for (const mode of ['large', 'large-nonblocking']) {
  test(`long multibyte records reach a stalled reader as whole lines (${mode})`, async () => {
    const { code, text } = await run(mode, PAUSE_MS)
    assert.equal(code, 0)
    const lines = text.split('\n')
    assert.equal(lines.at(-1), '')
    const written = lines.slice(0, -1)
    const events = written.map(
      (line) => (JSON.parse(line) as { event: string; role: string }).event,
    )
    assert.equal(events.length, LARGE_RECORDS + 1)
    assert.deepEqual(events.slice(-2), ['match_scan_failed', 'web_draining'])
    assert.ok(Buffer.byteLength(text) > 1_000_000)
  })
}

test('a record written just before process.exit arrives', async () => {
  const { code, text } = await run('exit')
  assert.equal(code, 1)
  assert.equal(records(text)[0]!.event, 'match_scan_failed')
})

test('a record written just before an uncaught throw arrives', async () => {
  const { code, text } = await run('throw')
  assert.notEqual(code, 0)
  assert.equal(records(text)[0]!.event, 'match_scan_failed')
})
