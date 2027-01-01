// Owns the disposable PostgreSQL the intake PG and functional tiers run against
// (tooling/intake-test-pg/compose.yaml), separate from the shared development server.
const { spawnSync } = require('node:child_process')
const { mkdtemp, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { randomBytes } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const { jsonLines } = require('#/dev/docker-cli.ts')

const TEST_PG = {
  host: '127.0.0.1',
  port: 55434,
  project: 'bench-intake-test',
  service: 'intake-test-pg',
  container: 'bench-intake-test-pg',
  ownerLabel: 'bench-intake.owner',
  owner: 'intake-test',
}

function composeFile() {
  return resolve(__dirname, '../../tooling/intake-test-pg/compose.yaml')
}

/** Refuses a port or container this script does not own. */
function assertOwnership(containers, run) {
  const existing = containers.find((row) => row.Names === TEST_PG.container)
  const portTaken = containers.some(
    (row) =>
      row.Names !== TEST_PG.container && String(row.Ports ?? '').includes(`:${TEST_PG.port}->`),
  )
  if (portTaken) {
    throw new Error('test_pg_port_not_owned')
  }
  if (existing) {
    ownedConfig(run)
  }
}

function ownedConfig(run) {
  const inspected = JSON.parse(run('inspect', TEST_PG.container))[0]
  if (inspected.Config?.Labels?.[TEST_PG.ownerLabel] !== TEST_PG.owner) {
    throw new Error('test_pg_not_owned')
  }
  return inspected.Config
}

/**
 * The container's own configuration holds its admin secret, so every checkout and state directory
 * reads the same one, and a container that restarts with empty tmpfs initialises with it again.
 */
function containerSecret(run) {
  const entry = (ownedConfig(run).Env ?? []).find((line) => line.startsWith('POSTGRES_PASSWORD='))
  const secret = entry?.slice('POSTGRES_PASSWORD='.length)
  if (!secret || !/^[0-9a-f]{48}$/.test(secret)) {
    throw new Error('test_pg_secret_unreadable')
  }
  return secret
}

/** Bounds waiting for the server to accept TCP connections. */
const READY_WAIT_MS = 60_000

/**
 * Checks TCP from inside the container, which only the final server passes; the socket-only
 * server the image runs while initialising does not. A container created by an older version
 * may have a health check that does not, and `--no-recreate` keeps it.
 */
async function awaitReady(run) {
  const deadline = performance.now() + READY_WAIT_MS
  for (;;) {
    try {
      run(
        'exec',
        TEST_PG.container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-p',
        '5432',
        '-U',
        'postgres',
      )
      return
    } catch {
      if (performance.now() > deadline) {
        throw new Error('test_pg_not_ready')
      }
    }
    await sleep(500)
  }
}

function composeUp(env, docker, envFile) {
  return spawnSync(
    docker,
    [
      'compose',
      '-f',
      composeFile(),
      '-p',
      TEST_PG.project,
      'up',
      '-d',
      '--no-recreate',
      '--wait',
      TEST_PG.service,
    ],
    {
      env: { ...env, BENCH_INTAKE_TEST_ENV_FILE: envFile },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  )
}

/**
 * Starts the test server if it is not running and returns its admin URL. A running server is
 * never recreated, because another checkout's tier may be using it. The fresh secret written
 * here only takes effect when this call creates the container.
 */
async function ensureTestPg(env, docker, run) {
  assertOwnership(jsonLines(run('ps', '-a', '--format', 'json')), run)
  const directory = await mkdtemp(join(tmpdir(), 'intake-test-pg-'))
  try {
    const envFile = join(directory, 'intake-test-db.env')
    await writeFile(envFile, `POSTGRES_PASSWORD=${randomBytes(24).toString('hex')}\n`, {
      mode: 0o600,
    })
    let result = composeUp(env, docker, envFile)
    if (result.status !== 0) {
      // Another checkout may have created the container first; start or wait on that one.
      result = composeUp(env, docker, envFile)
    }
    if (result.status !== 0) {
      throw new Error('test_pg_start_failed')
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
  const url = new URL(`postgresql://${TEST_PG.host}:${TEST_PG.port}/postgres`)
  url.username = 'postgres'
  url.password = containerSecret(run)
  await awaitReady(run)
  return url.toString()
}

module.exports = { TEST_PG, ensureTestPg }
