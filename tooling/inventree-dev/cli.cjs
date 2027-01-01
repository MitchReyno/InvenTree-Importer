#!/usr/bin/env node
const { createRequire } = require('node:module')
const { spawn } = require('node:child_process')
const { homedir } = require('node:os')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { developmentEnvironment } = require('../dev/environment.cjs')
const { pauseApps } = require('../dev/pause.cjs')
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
pnpm dev:inventree:reset [--write] [--database-server | --keep-app]
  wipe InvenTree (and with --database-server, every intake dev database); without --write, only
  print what it would do. --keep-app keeps the app and its settings, for pnpm dev:clean, which
  wipes the app's batches first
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
    pauseApps: (roots) => pauseApps(roots, { log: (text) => process.stdout.write(text) }),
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

/** A reset's options. An unknown flag is refused, so a mistyped one can't wipe more or less. */
function resetOptions(flags) {
  if (flags.includes('--yes')) throw new lib.InventreeDevError('yes_was_removed_use_write')
  const known = ['--write', '--database-server', '--keep-app']
  const options = {
    write: flags.includes('--write'),
    databaseServer: flags.includes('--database-server'),
    keepApp: flags.includes('--keep-app'),
  }
  if (flags.some((flag) => !known.includes(flag)) || (options.databaseServer && options.keepApp)) {
    throw new lib.InventreeDevError('invalid_reset_arguments')
  }
  return options
}

function resetPlan({ databaseServer, keepApp }) {
  const app = keepApp
    ? 'The app and its settings stay.'
    : 'The next pnpm dev starts a new app, without the settings of the one you have now.'
  return `Would wipe the local InvenTree at ${lib.ORIGIN}: every part, stock item, order and user.
It is then started and seeded again, with new passwords, API tokens and sign-in client.
A running pnpm dev pauses meanwhile.
${databaseServer ? 'Would also wipe the shared database server, with every intake development database on it.' : app}

Nothing was changed. To do this, add --write.
`
}

async function main() {
  const [command, ...flags] = process.argv.slice(2)
  if (!command || command === 'help' || [command, ...flags].includes('--help')) {
    process.stdout.write(USAGE)
    return
  }
  const reset = command === 'reset' ? resetOptions(flags) : undefined
  if (reset && !reset.write) {
    process.stdout.write(resetPlan(reset))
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
    else if (reset) await lib.reset(ctx, reset)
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
