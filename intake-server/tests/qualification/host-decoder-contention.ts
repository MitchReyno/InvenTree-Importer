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

/** Bounds the whole check, including both runs' PostgreSQL setup on a loaded host. */
const OUTER_BOUND_MS = 10 * 60_000
/** How long killed runs may take to close their pipes before the check reports them left behind. */
const CLOSE_BOUND_MS = 10_000

const otherCheckout = process.argv[2]
assert.ok(otherCheckout, 'usage: host-decoder-contention.ts OTHER_CHECKOUT')
assert.equal(process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE, 'owned-sandbox')
assert.ok(process.env.INTAKE_TEST_ADMIN_URL, 'INTAKE_TEST_ADMIN_URL is required')

const runs = [
  {
    checkout: fileURLToPath(new URL('../../../', import.meta.url)),
    file: 'tests/pg/inbox.test.ts',
    name: 'inbox publishes only a ready retained original preview',
  },
  {
    checkout: resolve(otherCheckout),
    file: 'tests/pg/media-executor.test.ts',
    name: 'attachment no-effect repair preserves original approval',
  },
]

/** Starts one case in its checkout as the leader of its own process group. */
function startCase(run: (typeof runs)[number], rendezvous: string) {
  const child = spawn(
    'pnpm',
    [
      'exec',
      'tsx',
      '--test',
      '--test-reporter=spec',
      '--test-global-setup=tests/support/global-setup.ts',
      `--test-name-pattern=${run.name}`,
      run.file,
    ],
    {
      cwd: join(run.checkout, 'intake-server'),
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
  if (child.pid === undefined) {
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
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
    assert.match(result.output, /ℹ pass 1\b/, `${runs[index].file} ran no case`)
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
