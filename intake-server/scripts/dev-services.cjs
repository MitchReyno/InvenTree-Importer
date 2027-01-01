const { spawn, spawnSync } = require('node:child_process')
const { statSync } = require('node:fs')
const { mkdir, writeFile, rename } = require('node:fs/promises')
const { isAbsolute, relative, resolve } = require('node:path')
const { randomBytes } = require('node:crypto')
const { Pool } = require('pg')
// Reuse the runtime grant contract and dev identity through pinned Node's native type stripping.
const { grantAccess } = require('#/access/grants.ts')
const { grantFoundation } = require('#/operations/grants.ts')
const {
  PG,
  ALLOCATION,
  SERVER_ENV_FILE,
  SERVER_STATE_FILE,
  composeFile,
  readServerState,
  serverIdentity,
  serverUrl,
  stateDirectory,
} = require('#/dev/pg-identity.ts')
// The same allowlisted root .env as `pnpm dev`, so both agree on INTAKE_DEV_STATE.
const { developmentEnvironment } = require('../../tooling/dev/environment.cjs')
const {
  DockerNotRunningError,
  dockerPath,
  jsonLines,
  labels,
  requireDockerDaemon,
  runner,
  DOCKER_NOT_RUNNING_MESSAGE,
  DOCKER_NOT_RUNNING_STATUS,
} = require('#/dev/docker-cli.ts')
const { besideFiles, requireLocalDocker, runBeside } = require('./beside-test-pg.cjs')
const { ensureServerLogin, WEB_CONNECTION_LIMIT } = require('#/dev/connection-limit.ts')
const { ensureTestPg, TEST_PG } = require('./test-pg.cjs')

/** Tiers that run against the disposable test server rather than the shared one. */
const TEST_ACTIONS = { test: 'test:pg', 'test:functional': 'test:functional' }

/** Named files against the test server: what a change runs locally, since CI runs the tiers. */
const TEST_FILES = 'test:files'
const TEST_FILE = /\.(integration|functional|functional\.serial)\.test\.ts$/
const TEST_FILES_LAUNCHER = 'scripts/run-test-files.cjs'
/** Runs the files in a container beside the test server, which answers them sooner. */
const BESIDE_PG = '--beside-pg'

/** A command given in a way it doesn't take, whose message is safe to show as it is. */
class UsageError extends Error {}

const MIGRATOR_CONNECTIONS = 8

const ACTIONS = ['start', 'test', TEST_FILES, 'e2e', 'migrate', 'test:functional', 'preview:manual']

function drifted(inspected) {
  const port = inspected.HostConfig?.PortBindings?.['5432/tcp']
  return (
    inspected.Config?.Image !== ALLOCATION.image ||
    JSON.stringify(inspected.Config?.Cmd) !== JSON.stringify(ALLOCATION.command) ||
    port?.length !== 1 ||
    port[0].HostIp !== PG.host ||
    port[0].HostPort !== String(PG.port) ||
    inspected.HostConfig.Memory !== ALLOCATION.memory ||
    inspected.HostConfig.NanoCpus !== ALLOCATION.nanoCpus ||
    inspected.HostConfig.PidsLimit !== ALLOCATION.pids ||
    inspected.HostConfig.RestartPolicy?.Name !== 'no' ||
    !inspected.Mounts?.some(
      (mount) =>
        mount.Type === 'volume' &&
        mount.Name === PG.volume &&
        mount.Destination === '/var/lib/postgresql/data',
    )
  )
}

async function writePrivate(path, content) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}`
  await writeFile(temporary, content, { mode: 0o600, flag: 'wx' })
  await rename(temporary, path)
}

/** A tier runs whole, so a file named after it would be ignored. */
function refuseTierArguments(action, argv) {
  if (argv.some((argument) => argument !== '--')) {
    throw new UsageError(
      `${action} runs the whole tier and takes no arguments. To run named files, use: pnpm db:intake ${TEST_FILES} <files>`,
    )
  }
}

async function runTestTier(command, env, docker, run) {
  const adminUrl = await ensureTestPg(env, docker, run)
  process.stdout.write('Test PostgreSQL ready: bench-intake-test-pg; secrets retained privately.\n')
  const result = spawnSync('pnpm', ['--filter', '@invimport/intake-server', command], {
    stdio: 'inherit',
    env: testPgEnvironment(env, adminUrl),
  })
  process.exitCode = result.status ?? 1
}

/** The files to run, as package paths: each an existing integration or functional test in it. */
function testFiles(argv) {
  const packageRoot = resolve(__dirname, '..')
  const files = (argv[0] === '--' ? argv.slice(1) : argv).map((file) =>
    relative(packageRoot, resolve(packageRoot, file)),
  )
  const valid = (file) =>
    TEST_FILE.test(file) &&
    !file.startsWith('..') &&
    !isAbsolute(file) &&
    statSync(resolve(packageRoot, file), { throwIfNoEntry: false })?.isFile()
  if (!files.length || !files.every(valid))
    throw new Error('test_files_must_be_integration_or_functional_files')
  return files
}

/** Whether the files run beside the server, and the arguments left. */
function besideOption(argv) {
  const named = argv[0] === '--' ? argv.slice(1) : argv
  return named[0] === BESIDE_PG
    ? { beside: true, rest: named.slice(1) }
    : { beside: false, rest: argv }
}

async function runTestFiles(files, beside, env, docker, run) {
  if (beside) {
    requireLocalDocker(docker, env)
  }
  const adminUrl = await ensureTestPg(env, docker, run)
  process.stdout.write('Test PostgreSQL ready: bench-intake-test-pg; secrets retained privately.\n')
  if (beside) {
    process.exitCode = await runBeside(docker, files, testPgEnvironment(env, adminUrl))
    return
  }
  // The launcher runs each file under the runner that owns it, after the sweep of databases a
  // stopped run left: two files at a time, then any serial files one at a time.
  const result = spawnSync(
    'pnpm',
    ['--filter', '@invimport/intake-server', 'exec', 'node', TEST_FILES_LAUNCHER, '--', ...files],
    { stdio: 'inherit', env: testPgEnvironment(env, adminUrl) },
  )
  process.exitCode = result.status ?? 1
}

/** The test server's admin configuration, as every tier on it receives it. */
function testPgEnvironment(env, adminUrl) {
  return {
    ...env,
    INTAKE_TEST_ADMIN_URL: adminUrl,
    INTAKE_TEST_ALLOW_CREATE_DATABASE: 'owned-sandbox',
    // Backup and restore tests run pg_dump and pg_restore inside the server's own container.
    INTAKE_TEST_PG_CONTAINER: TEST_PG.container,
  }
}

/**
 * Runs an end-to-end script (`test` unless one is named) against the test server, passing on any
 * further arguments, such as Playwright's `-g`. The run is spawned, not run synchronously, so a
 * SIGTERM can be passed on and its fixture can drop its database.
 */
async function runEndToEnd(script, rest, env, docker, run) {
  const adminUrl = await ensureTestPg(env, docker, run)
  process.stdout.write('Test PostgreSQL ready: bench-intake-test-pg; secrets retained privately.\n')
  const child = spawn('pnpm', ['--filter', '@invimport/e2e', script, ...rest], {
    stdio: 'inherit',
    env: testPgEnvironment(env, adminUrl),
  })
  // A terminal's Ctrl-C already reaches the child's group, so SIGINT only waits for it to finish.
  const wait = () => {}
  const forward = () => child.kill('SIGTERM')
  process.on('SIGINT', wait)
  process.on('SIGTERM', forward)
  const [code, signal] = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (exitCode, exitSignal) => resolve([exitCode, exitSignal]))
  })
  process.off('SIGINT', wait)
  process.off('SIGTERM', forward)
  process.exitCode = code ?? (signal ? 1 : 0)
}

async function main() {
  const action = process.argv[2] ?? 'status'
  // Refused before anything is inspected or started.
  if (TEST_ACTIONS[action]) {
    refuseTierArguments(action, process.argv.slice(3))
  }
  const { beside, rest: named } = besideOption(process.argv.slice(3))
  const files = action === TEST_FILES ? testFiles(named) : []
  if (action === TEST_FILES && beside && !besideFiles(files)) {
    throw new UsageError(`${BESIDE_PG} runs integration files only; run the others without it.`)
  }
  // Tests never read root `.env`; the test server keeps no checkout state to find through it.
  const settings =
    TEST_ACTIONS[action] || action === TEST_FILES || action === 'e2e'
      ? {}
      : await developmentEnvironment(resolve(__dirname, '../..'))
  const env = {
    ...process.env,
    ...(settings.INTAKE_DEV_STATE ? { INTAKE_DEV_STATE: settings.INTAKE_DEV_STATE } : {}),
  }
  if (action === 'identity') {
    // Docker-free and read-only: names the provisioned server, never creates it.
    process.stdout.write(`${await serverIdentity(env)}\n`)
    return
  }
  const directory = stateDirectory(env)
  const docker = await dockerPath(env)
  requireDockerDaemon(docker, env)
  const run = runner(docker)
  const containers = jsonLines(run('ps', '-a', '--format', 'json'))
  process.stdout.write(
    `Inspected containers: ${JSON.stringify(containers.map(({ Names, Image, Status, Ports }) => ({ Names, Image, Status, Ports })))}\n`,
  )
  process.stdout.write(run('compose', 'ls'))
  if (action === 'status') return
  if (!ACTIONS.includes(action)) throw new Error('unsupported_service_action')
  if (TEST_ACTIONS[action]) {
    await runTestTier(TEST_ACTIONS[action], env, docker, run)
    return
  }
  if (action === TEST_FILES) {
    await runTestFiles(files, beside, env, docker, run)
    return
  }
  if (action === 'e2e') {
    // pnpm may keep the `--` that separated these arguments from its own.
    const rest = process.argv.slice(4)
    await runEndToEnd(
      process.argv[3] ?? 'test',
      rest[0] === '--' ? rest.slice(1) : rest,
      env,
      docker,
      run,
    )
    return
  }

  const volumes = jsonLines(run('volume', 'ls', '--format', 'json'))
  const volume = volumes.find((row) => row.Name === PG.volume)
  if (volume && labels(volume.Labels)[PG.ownerLabel] !== PG.owner)
    throw new Error('service_not_owned')
  const existing = containers.find((row) => row.Names === PG.container)
  if (
    containers.some(
      (row) => row.Names !== PG.container && String(row.Ports ?? '').includes(`:${PG.port}->`),
    )
  )
    throw new Error('service_port_not_owned')

  let state
  try {
    state = await readServerState(env)
  } catch {
    throw new Error('invalid_owned_service_state')
  }
  if (!state && (volume || existing))
    throw new Error('inventree_db_state_missing_for_existing_volume')

  if (existing) {
    // Do not print inspect: Config.Env contains the private initialization secret.
    const inspected = JSON.parse(run('inspect', PG.container))[0]
    if (inspected.Config?.Labels?.[PG.ownerLabel] !== PG.owner) throw new Error('service_not_owned')
    if (drifted(inspected)) throw new Error('owned_service_allocation_changed_request_coordinator')
    if (!String(existing.Status).startsWith('Up') && action !== 'start')
      throw new Error('owned_service_stopped_run_start')
  } else if (action !== 'start') {
    throw new Error('owned_service_missing_run_start')
  }

  if (state && !volume && !existing) {
    // Re-created server: a new identity gives apps fresh namespaces; the secrets initialise it.
    state = { ...state, server_id: randomBytes(16).toString('hex') }
    await writePrivate(resolve(directory, SERVER_STATE_FILE), JSON.stringify(state))
  }
  if (!state) {
    state = {
      version: 1,
      server_id: randomBytes(16).toString('hex'),
      admin: randomBytes(24).toString('hex'),
      migrator: randomBytes(24).toString('hex'),
      app: randomBytes(24).toString('hex'),
    }
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(resolve(directory, SERVER_STATE_FILE), JSON.stringify(state), {
      mode: 0o600,
      flag: 'wx',
    })
  }
  if (action === 'start') {
    // Compose reads POSTGRES_PASSWORD from this file; it only applies when the volume is created.
    await writePrivate(resolve(directory, SERVER_ENV_FILE), `POSTGRES_PASSWORD=${state.admin}\n`)
    const result = spawnSync(
      docker,
      [
        'compose',
        '-f',
        composeFile(),
        '-p',
        PG.project,
        'up',
        '-d',
        '--no-recreate',
        '--wait',
        PG.service,
      ],
      {
        env: { ...env, BENCH_INVENTREE_DEV_STATE: directory },
        stdio: ['ignore', 'ignore', 'inherit'],
      },
    )
    if (result.status !== 0) throw new Error('postgres_start_failed')
  }

  const adminUrl = serverUrl('postgres', state.admin, 'postgres').toString()
  const migratorUrl = serverUrl('intake_dev_migrator', state.migrator, 'intake_dev').toString()
  const admin = new Pool({ connectionString: adminUrl, max: 1 })
  try {
    await ensureServerLogin(admin, 'intake_dev_migrator', state.migrator, MIGRATOR_CONNECTIONS)
    await ensureServerLogin(admin, 'intake_dev_app', state.app, WEB_CONNECTION_LIMIT)
    if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname='intake_dev' ")).rowCount)
      await admin.query('CREATE DATABASE intake_dev OWNER intake_dev_migrator')
  } finally {
    await admin.end()
  }
  process.stdout.write(
    `Owned PostgreSQL ready: inventree-db on loopback ${PG.port}; intake_dev; runtime/migration roles separate; secrets retained privately.\n`,
  )
  if (action !== 'start') {
    const command = action === 'test' ? 'test:pg' : action
    const result = spawnSync('pnpm', ['--filter', '@invimport/intake-server', command], {
      stdio: 'inherit',
      env: {
        ...env,
        INTAKE_TEST_ADMIN_URL: adminUrl,
        INTAKE_TEST_ALLOW_CREATE_DATABASE: 'owned-sandbox',
        INTAKE_DATABASE_URL: migratorUrl,
      },
    })
    process.exitCode = result.status ?? 1
    if (action === 'migrate' && result.status === 0) {
      const owner = new Pool({ connectionString: migratorUrl, max: 1 })
      try {
        await grantFoundation(owner, 'intake_dev_app')
        await grantAccess(owner, 'intake_dev_app')
      } finally {
        await owner.end()
      }
    }
  }
}
main().catch((error) => {
  if (error instanceof DockerNotRunningError) {
    if (!error.explained) {
      process.stderr.write(`${DOCKER_NOT_RUNNING_MESSAGE}\n`)
    }
    process.exitCode = DOCKER_NOT_RUNNING_STATUS
    return
  }
  if (error instanceof UsageError) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
    return
  }
  // Driver/child-process diagnostics may carry configuration; surface only safe codes.
  const message = /^[a-z_]+$/.test(error.message) ? error.message : 'owned_service_action_failed'
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
