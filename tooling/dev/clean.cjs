#!/usr/bin/env node
// Runs `pnpm dev:wipe-batches`, then `pnpm dev:inventree:reset`, keeping the app's settings.
// A run with no flags only prints the plan. Removal needs --write.

const { spawnSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const { developmentTargetFor } = require('./app-state.cjs')
const { developmentEnvironment } = require('./environment.cjs')
const { DevelopmentSettingsError, settingsRefusalLines } = require('./settings.cjs')
const { parseWipeArgs } = require('./wipe-batches.cjs')

const repository = resolve(__dirname, '../..')
const WIPE = join(__dirname, 'wipe-batches.cjs')
const INVENTREE = join(repository, 'tooling/inventree-dev/cli.cjs')

const USAGE = `pnpm dev:clean
    Print what would be removed.
pnpm dev:clean --write
    Remove every batch, then wipe the local InvenTree and seed it again. Stop pnpm dev first.
    Settings and saved agents stay.
`

const PLAN = `
It would then wipe the local InvenTree, with every part, stock item, order and user, and seed it
again with new passwords and API tokens.

Nothing was changed. To do both, run: pnpm dev:clean --write
`

const RESET_FAILED = `
The batches are gone, but the InvenTree reset did not finish.
Run pnpm dev:inventree up, then pnpm dev:clean --write again.
`

/** `run` takes a command's arguments and returns its exit status, which this passes on. */
function clean({ target, appState, write, run, log }) {
  // Batches read from another server, such as a live one, have nothing to do with this InvenTree.
  if (target.kind !== 'local-inventree') {
    throw new Error('clean_needs_local_inventree')
  }
  // Another app may share this InvenTree, and its batches would then name the wrong records.
  if (appState) {
    throw new Error('clean_refused_explicit_app_state')
  }
  const wiped = run([WIPE, ...(write ? ['--write'] : [])])
  if (wiped !== 0) {
    return wiped
  }
  if (!write) {
    log(PLAN)
    return 0
  }
  const reset = run([INVENTREE, 'reset', '--yes', '--keep-app'])
  if (reset !== 0) {
    log(RESET_FAILED)
  }
  return reset
}

async function main() {
  const { write, help } = parseWipeArgs(process.argv.slice(2))
  if (help) {
    process.stdout.write(USAGE)
    return
  }
  const settings = await developmentEnvironment(repository)
  const { target } = await developmentTargetFor(settings)
  process.exitCode = clean({
    target,
    appState: settings.INTAKE_APP_STATE,
    write,
    run: (args) => spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1,
    log: (text) => process.stdout.write(text),
  })
}

if (require.main === module) {
  main().catch((error) => {
    const lines =
      error instanceof DevelopmentSettingsError
        ? settingsRefusalLines(error)
        : [/^[a-z0-9_]+$/.test(error?.message ?? '') ? error.message : 'dev_clean_failed']
    process.stderr.write(`${lines.join('\n')}\n`)
    process.exitCode = 1
  })
}

module.exports = { INVENTREE, WIPE, clean }
