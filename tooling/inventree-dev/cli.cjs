#!/usr/bin/env node
const { createRequire } = require('node:module')
const { spawn } = require('node:child_process')
const { homedir } = require('node:os')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { developmentEnvironment } = require('../dev/environment.cjs')
const lib = require('./lib.cjs')
const seeding = require('./seed.cjs')
const { checkSignIn } = require('./sign-in-check.cjs')

const repository = resolve(__dirname, '../..')
const intake = join(repository, 'intake-server')
const intakeRequire = createRequire(join(intake, 'package.json'))
const {
  DOCKER_NOT_RUNNING_MESSAGE,
  DOCKER_NOT_RUNNING_STATUS,
  DockerNotRunningError,
  dockerPath,
  requireDockerDaemon,
} = intakeRequire('#/dev/docker-cli.ts')
const USAGE = `pnpm dev:inventree <command>

  up [--no-seed]   start the local InvenTree at ${lib.ORIGIN}, ready and seeded
  seed             re-run seeding (idempotent)
  down             stop InvenTree; the shared inventree-db keeps running
  status           show the stack's containers
  check-sign-in    check that InvenTree's OAuth2/OIDC provider does what signing in relies on
  env              print export lines for INVENTREE_URL and INVENTREE_TOKEN (writer)

pnpm dev:credentials
  print its passwords, API tokens and sign-in client
pnpm dev:inventree:reset --yes [--database-server | --keep-app]
  wipe InvenTree (and with --database-server, every intake dev database); --keep-app keeps the
  app's settings with it, for an app whose batches are already wiped, as pnpm dev:clean does
`

function spawnCapture(command, args, options) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, {
      env: options.env,
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', options.quiet ? 'pipe' : 'inherit'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr?.on('data', (chunk) => (stderr += chunk))
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          child.kill('SIGTERM')
        }, options.timeoutMs)
      : undefined
    child.once('error', reject)
    child.once('close', (status) => {
      clearTimeout(timer)
      done({ status: timedOut ? 1 : status, stdout, stderr, timedOut })
    })
  })
}

async function context(settings) {
  const identity = await import(pathToFileURL(join(intake, 'src/dev/pg-identity.ts')).href)
  const stateDir = identity.stateDirectory(settings)
  const docker = await dockerPath(settings)
  const childEnv = {
    ...process.env,
    ...(settings.INTAKE_DEV_STATE ? { INTAKE_DEV_STATE: settings.INTAKE_DEV_STATE } : {}),
    BENCH_INVENTREE_DEV_STATE: stateDir,
  }
  requireDockerDaemon(docker, childEnv)
  const pools = new Map()
  const ctx = {
    env: settings,
    stateDir,
    repository,
    home: homedir(),
    composeDir: __dirname,
    log: (line) => process.stdout.write(`${line}\n`),
    warn: (line) => process.stderr.write(`${line}\n`),
    docker: (args, options = {}) => spawnCapture(docker, args, { ...options, env: childEnv }),
    startServices: async () => {
      const result = await spawnCapture(
        process.execPath,
        [join(intake, 'scripts/dev-services.cjs'), 'start'],
        { env: childEnv, cwd: repository, quiet: false },
      )
      if (result.status === DOCKER_NOT_RUNNING_STATUS) {
        throw new DockerNotRunningError(true)
      }
      if (result.status !== 0) throw new lib.InventreeDevError('postgres_start_failed')
    },
    query: async (text, options = {}) => {
      const database = options.database ?? 'postgres'
      if (!/^[a-z_]+$/.test(database)) {
        throw new lib.InventreeDevError('inventree_dev_failed')
      }
      let pool = pools.get(database)
      if (!pool) {
        const { Pool } = intakeRequire('pg')
        const url = new URL((await identity.sharedServerAdmin(settings)).toString())
        url.pathname = `/${database}`
        pool = new Pool({ connectionString: url.toString(), max: 1 })
        pools.set(database, pool)
      }
      if (options.values) {
        return pool.query(text, options.values)
      }
      return pool.query(text)
    },
    seed: (state) => seeding.seed(ctx, state),
    close: async () => {
      await Promise.all([...pools.values()].map((pool) => pool.end()))
    },
  }
  return ctx
}

async function signInCheck(ctx) {
  await lib.withLock(ctx, async () => {
    const state = await lib.readState(ctx)
    if (!state?.tokens || !state.sign_in) {
      throw new lib.InventreeDevError('inventree_dev_not_ready_run_up')
    }
    const failed = await checkSignIn(ctx, state)
    ctx.log(failed.length ? `\n${failed.length} failed` : '\nAll checks passed')
    if (failed.length) throw new lib.InventreeDevError('sign_in_check_failed')
  })
}

async function main() {
  const [command, ...flags] = process.argv.slice(2)
  if (!command || command === '--help' || command === 'help') {
    process.stdout.write(USAGE)
    return
  }
  const settings = await developmentEnvironment(repository)
  const ctx = await context(settings)
  try {
    const has = (flag) => flags.includes(flag)
    if (command === 'up') await lib.up(ctx, { seed: !has('--no-seed') })
    else if (command === 'seed') await lib.seedCommand(ctx)
    else if (command === 'down') await lib.down(ctx)
    else if (command === 'status') await lib.status(ctx)
    else if (command === 'credentials') await lib.credentials(ctx)
    else if (command === 'env') await lib.envCommand(ctx)
    else if (command === 'check-sign-in') await signInCheck(ctx)
    else if (command === 'reset')
      await lib.reset(ctx, {
        yes: has('--yes'),
        databaseServer: has('--database-server'),
        keepApp: has('--keep-app'),
      })
    else throw new lib.InventreeDevError('unsupported_inventree_dev_command')
  } finally {
    await ctx.close()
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
  // Driver and child-process errors may carry configuration; name only stable codes.
  const code = /^[a-z_]+$/.test(error?.message ?? '') ? error.message : 'inventree_dev_failed'
  process.stderr.write(`${code}\n`)
  process.exitCode = 1
})
