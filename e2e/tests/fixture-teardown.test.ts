import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { freePort, until } from '@invimport/test-kit/io'

// Every way the fixture can end leaves no fixture process and no database: a passing and a
// failing Playwright run, a setup failure inside `manualFixture`, a signal during an acquisition
// and a signal after the first child but before readiness. Needs the test server's admin URL
// (`pnpm db:intake e2e test:fixture`); see README.md.

const INTAKE_SERVER = fileURLToPath(new URL('../../intake-server/', import.meta.url))
const PLAYWRIGHT = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const TEARDOWN_CONFIG = fileURLToPath(new URL('./teardown/playwright.config.ts', import.meta.url))
/** Inside Playwright's shutdown timeout, which the fixture must also meet. */
const EXIT_DEADLINE_MS = 90_000

let admin: pg.Pool
let scratch: string

before(async () => {
  const url = process.env.INTAKE_TEST_ADMIN_URL
  assert.ok(url, 'INTAKE_TEST_ADMIN_URL is required: run through `pnpm db:intake e2e`')
  admin = new pg.Pool({ connectionString: url, max: 1 })
  scratch = await mkdtemp(join(tmpdir(), 'e2e-teardown-'))
})

after(async () => {
  await admin?.end()
  await rm(scratch, { recursive: true, force: true })
})

/** Files the fixture writes what it allocated to, and the environment that names them. */
async function run(name: string) {
  const databaseLog = join(scratch, `${name}.databases`)
  const stateFile = join(scratch, `${name}.state`)
  const env = {
    ...process.env,
    E2E_APP_PORT: String(await freePort()),
    E2E_READY_PORT: String(await freePort()),
    INTAKE_TEST_DATABASE_LOG: databaseLog,
    INTAKE_E2E_STATE: stateFile,
  }
  return { env, databaseLog, stateFile }
}

async function lines(path: string) {
  try {
    return (await readFile(path, 'utf8')).split('\n').filter(Boolean)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw error
  }
}

/** The databases and processes a run left behind, from what it recorded as it went. */
async function leftovers(files: { databaseLog: string; stateFile: string }) {
  const databases = await lines(files.databaseLog)
  const state = (await lines(files.stateFile)).map((line) => JSON.parse(line) as object)
  const pids = state.flatMap((entry) => Object.values(entry)).filter((pid) => Number.isInteger(pid))
  const remainingDatabases = []
  for (const name of databases) {
    const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
    if (found.rowCount) {
      remainingDatabases.push(name)
    }
  }
  const livePids = pids.filter((pid) => alive(pid as number))
  return { databases, pids, remainingDatabases, livePids }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return false
    }
    throw error
  }
}

/** Starts a child in its own process group, as Playwright starts its web server. */
function started(command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout!.on('data', (bytes: Buffer) => {
    output += bytes.toString()
  })
  child.stderr!.on('data', (bytes: Buffer) => {
    output += bytes.toString()
  })
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code))
  })
  return {
    child,
    exited,
    get output() {
      return output
    },
  }
}

async function exitCode(run: {
  child: ChildProcess
  exited: Promise<number | null>
  output: string
}) {
  const timer = setTimeout(() => {
    process.kill(-run.child.pid!, 'SIGKILL')
  }, EXIT_DEADLINE_MS)
  try {
    return await run.exited
  } finally {
    clearTimeout(timer)
  }
}

function fixture(env: NodeJS.ProcessEnv) {
  return started(
    process.execPath,
    ['--import', 'tsx', 'tests/fixtures/e2e-server.ts'],
    env,
    INTAKE_SERVER,
  )
}

function playwright(env: NodeJS.ProcessEnv) {
  const e2e = fileURLToPath(new URL('..', import.meta.url))
  return started(process.execPath, [PLAYWRIGHT, 'test', '-c', TEARDOWN_CONFIG], env, e2e)
}

async function assertNothingLeft(
  files: { databaseLog: string; stateFile: string },
  output: string,
) {
  const left = await leftovers(files)
  assert.equal(left.databases.length, 1, `one database was created\n${output}`)
  assert.deepEqual(left.remainingDatabases, [], `the database was dropped\n${output}`)
  assert.deepEqual(left.livePids, [], `no fixture process remains\n${output}`)
  return left
}

for (const outcome of ['passes', 'fails'] as const) {
  test(`a journey run that ${outcome} stops the fixture and drops its database`, async () => {
    const files = await run(`journey-${outcome}`)
    const env = outcome === 'fails' ? { ...files.env, E2E_TEARDOWN_FAIL: '1' } : files.env
    const playwrightRun = playwright(env)
    const code = await exitCode(playwrightRun)
    assert.equal(code, outcome === 'passes' ? 0 : 1, playwrightRun.output)
    const left = await assertNothingLeft(files, playwrightRun.output)
    // The fixture, its web child and its runner.
    assert.equal(left.pids.length, 3, playwrightRun.output)
  })
}

test('a setup failure inside manualFixture drops the database it made', async () => {
  const files = await run('after-database')
  const fixtureRun = fixture({ ...files.env, INTAKE_E2E_FAULT: 'after-database' })
  assert.equal(await exitCode(fixtureRun), 1, fixtureRun.output)
  assert.match(fixtureRun.output, /startup failed: e2e_fault_after_database/)
  await assertNothingLeft(files, fixtureRun.output)
})

for (const [fault, children] of [
  ['acquisition', 0],
  ['before-ready', 1],
] as const) {
  test(`a signal at ${fault} stops the fixture and drops its database`, async () => {
    const files = await run(fault)
    const fixtureRun = fixture({ ...files.env, INTAKE_E2E_FAULT: fault })
    await until(
      `the fixture held at ${fault}`,
      () => fixtureRun.output,
      (output) => output.includes(`held at ${fault}`) || fixtureRun.child.exitCode !== null,
      { timeoutMs: 120_000, intervalMs: 100 },
    )
    assert.equal(fixtureRun.child.exitCode, null, fixtureRun.output)
    // To the group, as Playwright's graceful shutdown sends it.
    process.kill(-fixtureRun.child.pid!, 'SIGTERM')
    assert.equal(await exitCode(fixtureRun), 0, fixtureRun.output)
    const left = await assertNothingLeft(files, fixtureRun.output)
    assert.equal(left.pids.length, 1 + children, fixtureRun.output)
  })
}

test('a server already on the app port receives no journey request', async () => {
  const files = await run('port-taken')
  const requests: string[] = []
  const squatter = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    response.end('squatter')
  })
  squatter.listen(Number(files.env.E2E_APP_PORT), '127.0.0.1')
  await once(squatter, 'listening')
  try {
    const playwrightRun = playwright(files.env)
    const code = await exitCode(playwrightRun)
    assert.notEqual(code, 0, playwrightRun.output)
    assert.match(playwrightRun.output, /e2e_port_taken/)
    assert.deepEqual(requests, [])
    assert.deepEqual(await lines(files.databaseLog), [], 'nothing was allocated')
  } finally {
    await new Promise<void>((resolve) => squatter.close(() => resolve()))
  }
})
