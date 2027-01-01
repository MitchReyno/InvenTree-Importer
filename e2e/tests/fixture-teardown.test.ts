import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { until } from '@invimport/test-kit/io'
import config from '../playwright.config.ts'

// Every way the fixture can end leaves no fixture process and no database: a passing and a
// failing Playwright run, a setup failure inside `manualFixture`, a signal during an acquisition,
// a signal after the first child but before readiness, and a parent killed outright. A release
// that fails, or a fixture that never exits, fails the run. Needs the test server's admin URL (`pnpm db:intake e2e test:fixture`);
// see README.md.

const INTAKE_SERVER = fileURLToPath(new URL('../../intake-server/', import.meta.url))
/** The `test:journeys` launcher: Playwright, then the fixture's stop report. */
const JOURNEYS = fileURLToPath(new URL('../scripts/journeys.cjs', import.meta.url))
const TEARDOWN_CONFIG = fileURLToPath(new URL('./teardown/playwright.config.ts', import.meta.url))
/** The command Playwright starts the fixture with, through a shell. */
const SERVER_COMMAND = (config.webServer as { command: string }).command
/**
 * Starts the fixture through a shell with Playwright's command, as a runner would, and exits once
 * its driver is gone, so a driver interrupted by Ctrl-C leaves no launcher holding the fixture.
 */
const LAUNCHER = [
  "require('node:child_process').spawn(process.env.E2E_SERVER_COMMAND, {",
  "  shell: true, stdio: 'inherit', env: { ...process.env, E2E_PARENT_PID: String(process.pid) },",
  '})',
  'const driver = Number(process.env.E2E_DRIVER_PID)',
  'setInterval(() => { if (process.ppid !== driver) process.exit(0) }, 200)',
].join('\n')
/** A driver standing in for this test process: it starts the launcher in its own group, then waits. */
const DRIVER = [
  "const launcher = require('node:child_process').spawn(process.execPath, ['-e', process.env.E2E_LAUNCHER], {",
  "  detached: true, stdio: 'inherit', env: { ...process.env, E2E_DRIVER_PID: String(process.pid) },",
  '})',
  'console.log(`launcher ${launcher.pid}`)',
  'setInterval(() => {}, 60_000)',
].join('\n')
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
    ...(await testPorts()),
    INTAKE_TEST_DATABASE_LOG: databaseLog,
    INTAKE_E2E_STATE: stateFile,
  }
  return { env, databaseLog, stateFile }
}

/**
 * Two distinct free ports below every platform's ephemeral range, so neither a second free-port
 * lookup nor a server the fixture binds on port 0 can be handed one of them.
 */
async function testPorts() {
  const ports = new Set<number>()
  while (ports.size < 2) {
    const port = 20_000 + Math.floor(Math.random() * 10_000)
    if (!ports.has(port) && (await bindable(port))) {
      ports.add(port)
    }
  }
  const [app, ready] = [...ports]
  return { E2E_APP_PORT: String(app), E2E_READY_PORT: String(ready) }
}

async function bindable(port: number) {
  const probe = createServer()
  probe.listen(port, '127.0.0.1')
  try {
    await once(probe, 'listening')
  } catch {
    return false
  }
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return true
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
  const logged = await lines(files.databaseLog)
  const databases = logged.filter((line) => !line.startsWith('role '))
  const roles = logged
    .filter((line) => line.startsWith('role '))
    .map((line) => line.slice('role '.length))
  const state = (await lines(files.stateFile)).map((line) => JSON.parse(line) as object)
  const pids = state
    .flatMap((entry: { fixture?: number; child?: number }) => [entry.fixture, entry.child])
    .filter((pid) => Number.isInteger(pid))
  const remainingDatabases = []
  for (const name of databases) {
    const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
    if (found.rowCount) {
      remainingDatabases.push(name)
    }
  }
  const remainingRoles = []
  for (const name of roles) {
    const found = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])
    if (found.rowCount) {
      remainingRoles.push(name)
    }
  }
  const livePids = pids.filter((pid) => alive(pid as number))
  return { databases, roles, pids, remainingDatabases, remainingRoles, livePids }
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

let outputs = 0

/**
 * Starts a child writing to a file, so its output has no pipe to break when this process is
 * interrupted. A fixture gets its own process group, as Playwright starts its web server; a
 * Playwright run stays in this group, so a terminal's Ctrl-C reaches it and it stops its server.
 */
function started(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  { ownGroup }: { ownGroup: boolean },
) {
  const log = join(scratch, `output-${(outputs += 1)}.log`)
  const fd = openSync(log, 'w')
  const child = spawn(command, args, { cwd, env, detached: ownGroup, stdio: ['ignore', fd, fd] })
  closeSync(fd)
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code))
  })
  return {
    child,
    exited,
    ownGroup,
    get output() {
      return readFileSync(log, 'utf8')
    },
  }
}

/** A child `started` launched, with its exit and whether it leads its own process group. */
type StartedRun = {
  child: ChildProcess
  exited: Promise<number | null>
  ownGroup: boolean
}

async function exitCode(run: StartedRun) {
  const timer = setTimeout(() => {
    process.kill(run.ownGroup ? -run.child.pid! : run.child.pid!, 'SIGKILL')
  }, EXIT_DEADLINE_MS)
  try {
    return await run.exited
  } finally {
    clearTimeout(timer)
  }
}

/** Stops a fixture group still running when a case fails before stopping it, as Playwright would. */
async function release(run: StartedRun) {
  if (run.child.exitCode === null && run.child.signalCode === null) {
    signalGroup(run.child.pid!, 'SIGTERM')
    await exitCode(run)
  }
}

function fixture(env: NodeJS.ProcessEnv) {
  env = { E2E_PARENT_PID: String(process.pid), ...env }
  return started(
    process.execPath,
    ['--import', 'tsx', 'tests/fixtures/e2e-server.ts'],
    env,
    INTAKE_SERVER,
    { ownGroup: true },
  )
}

function playwright(env: NodeJS.ProcessEnv) {
  const e2e = fileURLToPath(new URL('..', import.meta.url))
  return started(process.execPath, [JOURNEYS, '-c', TEARDOWN_CONFIG], env, e2e, {
    ownGroup: false,
  })
}

async function assertNothingLeft(
  files: { databaseLog: string; stateFile: string },
  output: string,
  { roles = true }: { roles?: boolean } = {},
) {
  const left = await leftovers(files)
  assert.equal(left.databases.length, 1, `one database was created\n${output}`)
  if (roles) {
    assert.ok(left.roles.length > 0, `roles were recorded\n${output}`)
  }
  assert.deepEqual(left.remainingDatabases, [], `the database was dropped\n${output}`)
  assert.deepEqual(left.remainingRoles, [], `the roles were dropped\n${output}`)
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
    // The journey ran to its end: it passed, or failed at the deliberate assertion.
    assert.match(
      playwrightRun.output,
      outcome === 'passes' ? /\b1 passed\b/ : /Error: a deliberately failed journey/,
    )
    const left = await assertNothingLeft(files, playwrightRun.output)
    // The fixture, its web child and its runner.
    assert.equal(left.pids.length, 3, playwrightRun.output)
  })
}

test('a release that fails fails a passing journey run', async () => {
  const files = await run('release')
  const playwrightRun = playwright({ ...files.env, INTAKE_E2E_FAULT: 'release' })
  assert.equal(await exitCode(playwrightRun), 1, playwrightRun.output)
  assert.match(playwrightRun.output, /\b1 passed\b/)
  assert.match(playwrightRun.output, /shutdown problem: fixture_release_failed/)
  assert.match(playwrightRun.output, /the fixture did not stop cleanly \(it exited 1\)/)
  // The failing release runs last, so everything else was released first.
  await assertNothingLeft(files, playwrightRun.output)
})

test('a fixture that never exits after stopping fails a passing journey run', async () => {
  const files = await run('linger')
  const playwrightRun = playwright({
    ...files.env,
    INTAKE_E2E_FAULT: 'linger',
    E2E_SHUTDOWN_MS: '5000',
  })
  assert.equal(await exitCode(playwrightRun), 1, playwrightRun.output)
  assert.match(playwrightRun.output, /\b1 passed\b/)
  assert.match(playwrightRun.output, /it was killed after it stopped 0/)
  await assertNothingLeft(files, playwrightRun.output)
})

test('a setup failure inside manualFixture drops the database it made', async () => {
  const files = await run('after-database')
  const fixtureRun = fixture({ ...files.env, INTAKE_E2E_FAULT: 'after-database' })
  assert.equal(await exitCode(fixtureRun), 1, fixtureRun.output)
  assert.match(fixtureRun.output, /startup failed: e2e_fault_after_database/)
  await assertNothingLeft(files, fixtureRun.output, { roles: false })
})

test('a listener that takes the app port after the check is sent no request', async () => {
  const files = await run('app-port-squatted')
  const fixtureRun = fixture({ ...files.env, INTAKE_E2E_FAULT: 'app-port-squatted' })
  assert.equal(await exitCode(fixtureRun), 1, fixtureRun.output)
  assert.match(fixtureRun.output, /startup failed: manual_web_failed/)
  const squatted = (await lines(files.stateFile)).filter((line) => line.includes('squatted'))
  assert.deepEqual(squatted, [])
  await assertNothingLeft(files, fixtureRun.output)
})

test('a failed write after the readiness listener is registered still frees its port', async () => {
  const files = await run('held-write')
  const fixtureRun = fixture({ ...files.env, INTAKE_E2E_FAULT: 'held-write' })
  assert.equal(await exitCode(fixtureRun), 1, fixtureRun.output)
  // An open listener keeps the process alive, so exiting by itself shows the port was released.
  assert.equal(fixtureRun.child.signalCode, null, 'it exited by itself')
  assert.match(fixtureRun.output, /startup failed: e2e_fault_held_write/)
  assert.deepEqual(await lines(files.databaseLog), [], 'nothing was allocated')
})

for (const [fault, children] of [
  ['acquisition', 0],
  ['before-ready', 1],
] as const) {
  test(`a signal at ${fault} stops the fixture and drops its database`, async () => {
    const files = await run(fault)
    const fixtureRun = fixture({ ...files.env, INTAKE_E2E_FAULT: fault })
    try {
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
    } finally {
      await release(fixtureRun)
    }
    const left = await assertNothingLeft(files, fixtureRun.output)
    assert.equal(left.pids.length, 1 + children, fixtureRun.output)
  })
}

test(
  'a fixture whose parent is gone before it starts watching allocates nothing',
  { timeout: 60_000 },
  async () => {
    const files = await run('parent-gone-early')
    // A launcher that died before the fixture loaded: its recorded parent is no longer its parent.
    const fixtureRun = fixture({ ...files.env, E2E_PARENT_PID: String(process.ppid) })
    try {
      await until(
        'the fixture to stop by itself',
        () => fixtureRun.child.exitCode,
        (code) => code !== null,
        { timeoutMs: 30_000, intervalMs: 100 },
      )
      assert.match(fixtureRun.output, /the process that started the fixture is gone/)
      assert.deepEqual(await lines(files.databaseLog), [], 'nothing was allocated')
      const made = (await lines(files.stateFile)).filter((line) => !line.includes('"fixture"'))
      assert.deepEqual(made, [], 'no port was held and no child started')
    } finally {
      await release(fixtureRun)
    }
  },
)

test('a fixture whose parent is killed stops and drops its database', async () => {
  const files = await run('parent-killed')
  // A parent that starts the fixture through a shell with Playwright's command, then waits.
  const parent = started(
    process.execPath,
    ['-e', LAUNCHER],
    { ...files.env, E2E_SERVER_COMMAND: SERVER_COMMAND, E2E_DRIVER_PID: String(process.pid) },
    INTAKE_SERVER,
    { ownGroup: true },
  )
  try {
    await until(
      'the fixture ready',
      () => parent.output,
      (output) => output.includes('ready at') || parent.child.exitCode !== null,
      { timeoutMs: 120_000, intervalMs: 100 },
    )
    assert.equal(parent.child.exitCode, null, parent.output)
    // Only the parent, as a runner killed outright would leave it.
    process.kill(parent.child.pid!, 'SIGKILL')
    const fixturePid = (await lines(files.stateFile))
      .map((line) => JSON.parse(line) as { fixture?: number })
      .find((entry) => entry.fixture)!.fixture!
    await until(
      'the fixture gone',
      () => alive(fixturePid),
      (live) => !live,
      {
        timeoutMs: EXIT_DEADLINE_MS,
        intervalMs: 200,
      },
    )
    assert.match(parent.output, /the process that started the fixture is gone/)
    await assertNothingLeft(files, parent.output)
  } finally {
    // A fixture still running on failure stops as Playwright would stop it, and drops its database.
    signalGroup(parent.child.pid!, 'SIGTERM')
  }
})

test('a driver interrupted while its fixture runs leaves no launcher, fixture or database', async () => {
  const files = await run('driver-killed')
  const driver = started(
    process.execPath,
    ['-e', DRIVER],
    { ...files.env, E2E_SERVER_COMMAND: SERVER_COMMAND, E2E_LAUNCHER: LAUNCHER },
    INTAKE_SERVER,
    { ownGroup: true },
  )
  let launcherPid: number | undefined
  try {
    await until(
      'the fixture ready',
      () => driver.output,
      (output) => output.includes('ready at') || driver.child.exitCode !== null,
      { timeoutMs: 120_000, intervalMs: 100 },
    )
    assert.equal(driver.child.exitCode, null, driver.output)
    launcherPid = Number(/launcher (\d+)/.exec(driver.output)![1])
    // Only the driver, as Ctrl-C ends the test process and leaves its detached launcher.
    process.kill(driver.child.pid!, 'SIGKILL')
    const fixturePid = (await lines(files.stateFile))
      .map((line) => JSON.parse(line) as { fixture?: number })
      .find((entry) => entry.fixture)!.fixture!
    for (const [what, pid] of [
      ['launcher', launcherPid],
      ['fixture', fixturePid],
    ] as const) {
      await until(
        `the ${what} gone`,
        () => alive(pid),
        (live) => !live,
        {
          timeoutMs: EXIT_DEADLINE_MS,
          intervalMs: 200,
        },
      )
    }
    assert.match(driver.output, /the process that started the fixture is gone/)
    await assertNothingLeft(files, driver.output)
  } finally {
    signalGroup(driver.child.pid!, 'SIGTERM')
    if (launcherPid) {
      signalGroup(launcherPid, 'SIGTERM')
    }
  }
})

test('a second interrupt while the fixture stops still drops its database', async () => {
  const files = await run('second-interrupt')
  const playwrightRun = playwright({ ...files.env, INTAKE_E2E_FAULT: 'slow-stop' })
  try {
    await until(
      'the journey to finish',
      () => playwrightRun.output,
      (output) => output.includes('the app mounts') || playwrightRun.child.exitCode !== null,
      { timeoutMs: 120_000, intervalMs: 100 },
    )
    assert.equal(playwrightRun.child.exitCode, null, playwrightRun.output)
    const interruptedAt = Date.now()
    process.kill(playwrightRun.child.pid!, 'SIGINT')
    await until(
      'the fixture to begin stopping',
      () => playwrightRun.output,
      (output) => output.includes('stopping slowly') || playwrightRun.child.exitCode !== null,
      { timeoutMs: 30_000, intervalMs: 50 },
    )
    assert.equal(playwrightRun.child.exitCode, null, playwrightRun.output)
    // Playwright ignores a second SIGINT for one second, so the interrupt lands after that.
    const waitMs = Math.max(0, 1100 - (Date.now() - interruptedAt))
    await new Promise((resolve) => setTimeout(resolve, waitMs))
    assert.equal(playwrightRun.child.exitCode, null, playwrightRun.output)
    process.kill(playwrightRun.child.pid!, 'SIGINT')
    await exitCode(playwrightRun)
    const recorded = (await lines(files.stateFile))
      .map((line) => JSON.parse(line) as { fixture?: number; child?: number })
      .flatMap((entry) => [entry.fixture, entry.child])
      .filter((pid) => Number.isInteger(pid)) as number[]
    for (const pid of recorded) {
      await until(
        `process ${pid} gone`,
        () => alive(pid),
        (live) => !live,
        { timeoutMs: EXIT_DEADLINE_MS, intervalMs: 100 },
      )
    }
    await assertNothingLeft(files, playwrightRun.output)
  } finally {
    await release(playwrightRun)
  }
})

function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}

test('a fixture from another run, even once ready, is never taken for this one', async () => {
  const files = await run('ready-taken')
  const requests: string[] = []
  // Stands in for another run's fixture: provisioning on its first request, ready after.
  const other = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    response.writeHead(requests.length === 1 ? 503 : 200).end('{}')
  })
  other.listen(Number(files.env.E2E_READY_PORT), '127.0.0.1')
  await once(other, 'listening')
  try {
    const playwrightRun = playwright(files.env)
    const code = await exitCode(playwrightRun)
    assert.notEqual(code, 0, playwrightRun.output)
    assert.match(playwrightRun.output, new RegExp(`e2e_port_taken: ${files.env.E2E_READY_PORT}`))
    assert.deepEqual(requests, [], 'nothing asked the other fixture whether it was ready')
    assert.deepEqual(await lines(files.databaseLog), [], 'nothing was allocated')
  } finally {
    await new Promise<void>((resolve) => other.close(() => resolve()))
  }
})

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
