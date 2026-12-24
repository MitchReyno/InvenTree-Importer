// Runs one moved case from this checkout and one from another at the same time, each holding its
// decodes until the other's have arrived, and checks that each decoded through its own socket.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { findTest, caseSelector } from './decoder-selector.ts'
import launcher from '../../scripts/run-test-files.cjs'
import { killProcessGroup } from '../support/process-group.ts'

/** Bounds the whole check, including both runs' PostgreSQL setup on a loaded host. */
const OUTER_BOUND_MS = 10 * 60_000
/** How long killed runs may take to close their pipes before the check reports them left behind. */
const CLOSE_BOUND_MS = 10_000

const LAUNCHER = fileURLToPath(new URL('../../scripts/run-test-files.cjs', import.meta.url))

const otherCheckout = process.argv[2]
assert.ok(otherCheckout, 'usage: host-decoder-contention.ts OTHER_CHECKOUT')
assert.equal(process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE, 'owned-sandbox')
assert.ok(process.env.INTAKE_TEST_ADMIN_URL, 'INTAKE_TEST_ADMIN_URL is required')

const runs = [
  {
    checkout: fileURLToPath(new URL('../../../', import.meta.url)),
    stem: 'batch-settings-journey',
    name: 'one connected journey: autosave conflict and reconnect, location resolution, a counted lot and supervised record creation',
  },
  {
    checkout: resolve(otherCheckout),
    stem: 'media-executor',
    name: 'attachment no-effect repair preserves original approval and performs no second stock POST',
  },
].map((run) => ({ ...run, file: findTest(run.checkout, run.stem) }))

/**
 * Starts one case in its checkout as the leader of its own process group. This checkout's launcher
 * drives both, so the other checkout may run its files under another runner or have no launcher.
 */
function startCase(run: (typeof runs)[number], rendezvous: string) {
  const child = spawn(
    process.execPath,
    [
      LAUNCHER,
      `--checkout=${run.checkout}`,
      '--timeout=none',
      `--name-pattern=${caseSelector(run.name)}`,
      '--',
      run.file,
    ],
    {
      detached: true,
      env: { ...process.env, INTAKE_TEST_DECODER_RENDEZVOUS: rendezvous },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let output = ''
  child.stdout.on('data', (chunk: Buffer) => {
    output += String(chunk)
  })
  child.stderr.on('data', (chunk: Buffer) => {
    output += String(chunk)
  })
  // 'close' follows the exit and the end of both pipes, so the run and its output are complete.
  const exited = once(child, 'close').then(([code]) => ({ code: code as number | null, output }))
  return { child, exited }
}

function endGroup(child: ChildProcess) {
  if (child.pid !== undefined) {
    killProcessGroup(child.pid)
  }
}

const rendezvous = await mkdtemp(join(tmpdir(), 'decoder-rendezvous-'))
const started = runs.map((run) => startCase(run, rendezvous))
const outerBound = new AbortController()
const expired = new Promise<never>((_resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('outer_bound_expired')), OUTER_BOUND_MS)
  outerBound.signal.addEventListener('abort', () => clearTimeout(timer))
})
try {
  const results = await Promise.race([Promise.all(started.map((run) => run.exited)), expired])
  for (const [index, result] of results.entries()) {
    assert.equal(result.code, 0, `${runs[index].file} failed:\n${result.output}`)
    const [file] = launcher.parseResultLines(result.output)
    assert.equal(file?.passed, 1, `${runs[index].file} did not run exactly one case`)
  }
  const names = await readdir(rendezvous)
  const arrivals = await Promise.all(
    names
      .filter((name) => name.endsWith('.arrived'))
      .map(async (name) => JSON.parse(await readFile(join(rendezvous, name), 'utf8'))),
  )
  const sockets = new Set(arrivals.map((arrival: { socket: string }) => arrival.socket))
  const processes = new Set(arrivals.map((arrival: { pid: number }) => arrival.pid))
  assert.equal(processes.size, 2, 'both runs held a request at the rendezvous')
  assert.equal(sockets.size, 2, 'each run decoded through its own socket')
  assert.equal(names.filter((name) => name.endsWith('.done')).length, 2, 'both decodes completed')
  process.stdout.write(`${JSON.stringify({ arrivals, completed: names.sort() }, null, 2)}\n`)
} finally {
  outerBound.abort()
  for (const run of started) {
    endGroup(run.child)
  }
  const closed = Promise.allSettled(started.map((run) => run.exited)).then(() => true)
  const allClosed = await Promise.race([closed, delay(CLOSE_BOUND_MS, false)])
  await rm(rendezvous, { recursive: true, force: true })
  if (!allClosed) {
    // Reported without throwing, so a failure from the check itself is not replaced.
    process.stderr.write('a killed run did not close\n')
    process.exitCode = 1
  }
}
