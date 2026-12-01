// Owns the disposable PostgreSQL the intake PG and process tiers run against
// (tooling/intake-test-pg/compose.yaml), separate from the shared development server.
const { spawnSync } = require('node:child_process')
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises')
const { resolve } = require('node:path')
const { randomBytes } = require('node:crypto')
const { stateDirectory } = require('#/dev/pg-identity.ts')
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
const STATE_FILE = 'intake-test-db.json'
const ENV_FILE = 'intake-test-db.env'

function composeFile() {
  return resolve(__dirname, '../../tooling/intake-test-pg/compose.yaml')
}

async function writePrivate(path, content) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}`
  await writeFile(temporary, content, { mode: 0o600, flag: 'wx' })
  await rename(temporary, path)
}

/** The admin secret; it initialises the server each time its tmpfs data directory starts empty. */
async function adminSecret(directory, containerExists) {
  const path = resolve(directory, STATE_FILE)
  try {
    const state = JSON.parse(await readFile(path, 'utf8'))
    if (state.version !== 1 || !/^[0-9a-f]{48}$/.test(state.admin)) {
      throw new Error('invalid_test_pg_state')
    }
    return state.admin
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error('invalid_test_pg_state')
    }
  }
  if (containerExists) {
    // A new secret would not match the one this container was started with.
    throw new Error('test_pg_state_missing_remove_bench_intake_test_pg')
  }
  const admin = randomBytes(24).toString('hex')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(path, JSON.stringify({ version: 1, admin }), { mode: 0o600, flag: 'wx' })
  return admin
}

/** Refuses a port or container this script does not own; returns whether the container exists. */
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
    const inspected = JSON.parse(run('inspect', TEST_PG.container))[0]
    if (inspected.Config?.Labels?.[TEST_PG.ownerLabel] !== TEST_PG.owner) {
      throw new Error('test_pg_not_owned')
    }
  }
  return Boolean(existing)
}

/**
 * Starts the test server if it is not running and returns its admin URL. A running server is
 * never recreated, because another checkout's tier may be using it.
 */
async function ensureTestPg(env, docker, run) {
  const directory = stateDirectory(env)
  const containerExists = assertOwnership(jsonLines(run('ps', '-a', '--format', 'json')), run)
  const admin = await adminSecret(directory, containerExists)
  await writePrivate(resolve(directory, ENV_FILE), `POSTGRES_PASSWORD=${admin}\n`)
  const result = spawnSync(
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
      env: { ...env, BENCH_INTAKE_TEST_STATE: directory },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  )
  if (result.status !== 0) {
    throw new Error('test_pg_start_failed')
  }
  const url = new URL(`postgresql://${TEST_PG.host}:${TEST_PG.port}/postgres`)
  url.username = 'postgres'
  url.password = admin
  return url.toString()
}

module.exports = { TEST_PG, ensureTestPg }
