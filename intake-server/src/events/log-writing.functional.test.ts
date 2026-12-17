import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { TURN_CLAIMED_MARKER } from '#/agents/shared-vm/turns/turn-claimed.ts'

describe('log-writing', () => {
  const CHILD = fileURLToPath(new URL('../../tests/fixtures/log-child.ts', import.meta.url))
  const ROOT = fileURLToPath(new URL('../../', import.meta.url))
  /** How long the reader stops reading, long enough for the child's pipe to fill and stay full. */
  const PAUSE_MS = 3000
  /** Records in a large run: far more than a pipe holds, so the child must wait for its reader. */
  const LARGE_RECORDS = 30

  /** The longest a child may take to exit once its reader is reading. */
  const EXIT_DEADLINE_MS = 30_000

  /**
   * Runs the child; with `pauseMs`, stderr is not read until that long after it starts. The child
   * is killed and reaped when the test ends, and an exit past the deadline fails the test.
   */
  async function run(t: TestHooks, mode: string, pauseMs = 0) {
    const child = spawn(process.execPath, ['--import', 'tsx', CHILD, mode, String(LARGE_RECORDS)], {
      cwd: ROOT,
      env: { PATH: process.env.PATH },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    testCleanup(t).after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const gone = new Promise((resolve) => child.once('exit', resolve))
        child.kill('SIGKILL')
        await Promise.race([gone, delay(5000)])
      }
    })
    const chunks: Buffer[] = []
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve))
    child.stderr.pause()
    if (pauseMs > 0) {
      await delay(pauseMs)
    }
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.resume()
    const deadline = new AbortController()
    const code = await Promise.race([
      exited,
      delay(EXIT_DEADLINE_MS, undefined, { signal: deadline.signal }).then(() => {
        throw new Error(`log child (${mode}) did not exit within ${EXIT_DEADLINE_MS} ms`)
      }),
    ]).finally(() => deadline.abort())
    return { code, text: Buffer.concat(chunks).toString('utf8') }
  }

  function records(text: string) {
    return text
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  }

  for (const mode of ['large', 'large-nonblocking']) {
    test(`long multibyte records reach a stalled reader as whole lines (${mode})`, async (t) => {
      const { code, text } = await run(t, mode, PAUSE_MS)
      assert.strictEqual(code, 0)
      const lines = text.split('\n')
      assert.strictEqual(lines.at(-1), '')
      const written = lines.slice(0, -1)
      const events = written.map(
        (line) => (JSON.parse(line) as { event: string; role: string }).event,
      )
      assert.strictEqual(events.length, LARGE_RECORDS + 1)
      assert.deepEqual(events.slice(-2), ['match_scan_failed', 'web_draining'])
      assert.ok(Buffer.byteLength(text) > 1_000_000)
    })
  }

  test('a marker between records is written exactly as its own line', async (t) => {
    const { code, text } = await run(t, 'marker')
    assert.strictEqual(code, 0)
    const lines = text.split('\n')
    assert.strictEqual(lines.length, 4, text)
    assert.strictEqual(lines[1], TURN_CLAIMED_MARKER)
    assert.strictEqual(lines[3], '')
    assert.deepEqual(
      records(text).map((record) => record.event),
      ['web_draining', 'web_draining'],
    )
  })

  test('the guest’s claim report is one exact stderr line beside a record, and stdout stays empty', () => {
    const child = spawnSync(process.execPath, ['--import', 'tsx', CHILD, 'turn-claimed'], {
      cwd: ROOT,
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
      timeout: EXIT_DEADLINE_MS,
    })
    assert.strictEqual(child.status, 0, child.stderr)
    assert.strictEqual(child.stdout, '')
    // The relay matches this text and its newline, so both are spelled out here.
    const record = child.stderr.slice(0, child.stderr.indexOf('\n') + 1)
    assert.strictEqual(child.stderr, `${record}bench-turn-claimed\n`)
    assert.deepEqual(
      records(child.stderr).map((record) => record.event),
      ['web_draining'],
    )
  })

  test('a service whose startup fails while a listener holds it open still exits', async (t) => {
    const started = performance.now()
    const { code, text } = await run(t, 'held-open')
    assert.strictEqual(code, 1)
    assert.ok(performance.now() - started < 10_000, 'the process ended within its grace')
    assert.containSubset(records(text), [
      { event: 'process_stopped', error: { message: 'startup failed after listening' } },
    ])
  })

  test('a record written just before process.exit arrives', async (t) => {
    const { code, text } = await run(t, 'exit')
    assert.strictEqual(code, 1)
    assert.strictEqual(records(text)[0]!.event, 'match_scan_failed')
  })

  test('a record written just before an uncaught throw arrives', async (t) => {
    const { code, text } = await run(t, 'throw')
    assert.notStrictEqual(code, 0)
    assert.strictEqual(records(text)[0]!.event, 'match_scan_failed')
  })
})
