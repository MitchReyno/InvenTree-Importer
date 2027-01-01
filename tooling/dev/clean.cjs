#!/usr/bin/env node
// Runs `pnpm dev:wipe-batches`, then `pnpm dev:inventree:reset`, keeping the app's settings.
// A run with no flags only prints the plan. Removal needs --write.

const { spawnSync } = require('node:child_process')
const { readdir, realpath, unlink } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { appStateRoot, developmentTargetFor } = require('./app-state.cjs')
const { developmentEnvironment } = require('./environment.cjs')
const { DevelopmentSettingsError, settingsRefusalLines } = require('./settings.cjs')
const { holdDevelopmentApp, parseWipeArgs, pauseRunningApp } = require('./wipe-batches.cjs')

const repository = resolve(__dirname, '../..')
const WIPE = join(__dirname, 'wipe-batches.cjs')
const INVENTREE = join(repository, 'tooling/inventree-dev/cli.cjs')

const USAGE = `pnpm dev:clean
    Print what would be removed.
pnpm dev:clean --write
    Remove every batch, then wipe the local InvenTree and seed it again.
    A running pnpm dev pauses meanwhile. Settings and saved agents stay.
`

const NOTHING_CHANGED = '\nNothing was changed. To do both, run: pnpm dev:clean --write\n'

const RESET_FAILED = `
The batches are gone, but the InvenTree reset did not finish.
Run pnpm dev:inventree up, then pnpm dev:clean --write again.
`

const WITNESS = /^[a-f0-9-]{36}\.json$/

/**
 * Removes the record each InvenTree write left beside the app. The apply runner refuses to write
 * while one names a write the database no longer has, and both the batches and the InvenTree
 * these belong to are going. The activation stays.
 */
async function removeWitnesses(root) {
  const release = await holdDevelopmentApp(root)
  try {
    const directory = join(await realpath(root), 'retained/gate/witnesses')
    const names = await readdir(directory).catch((error) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    if (names.length === 0) return
    if ((await realpath(directory)) !== directory || !names.every((name) => WITNESS.test(name))) {
      process.stderr.write(`Only the app's own files belong in ${directory}\n`)
      throw new Error('unexpected_gate_contents')
    }
    for (const name of names) {
      await unlink(join(directory, name))
    }
  } finally {
    await release()
  }
}

/** `run` takes a command's arguments and returns its exit status, which this passes on. */
async function clean({ target, appState, write, run, log, pause, clearWitnesses }) {
  // Batches read from another server, such as a live one, have nothing to do with this InvenTree.
  if (target.kind !== 'local-inventree') {
    throw new Error('clean_needs_local_inventree')
  }
  // Another app may share this InvenTree, and its batches would then name the wrong records.
  if (appState) {
    throw new Error('clean_refused_explicit_app_state')
  }
  // One pause for both commands, which then find no app running.
  const resume = write ? await pause() : async () => {}
  try {
    return await wipeThenReset({ write, run, log, clearWitnesses })
  } finally {
    await resume()
  }
}

async function wipeThenReset({ write, run, log, clearWitnesses }) {
  const flags = write ? ['--write'] : []
  const wiped = run([WIPE, ...flags])
  if (wiped !== 0) {
    return wiped
  }
  if (write) {
    await clearWitnesses().catch((error) => {
      log(RESET_FAILED)
      throw error
    })
  } else {
    log('\n')
  }
  const reset = run([INVENTREE, 'reset', '--keep-app', ...flags])
  if (!write) {
    log(NOTHING_CHANGED)
  } else if (reset !== 0) {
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
  process.exitCode = await clean({
    target,
    appState: settings.INTAKE_APP_STATE,
    write,
    run: (args) => spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1,
    log: (text) => process.stdout.write(text),
    pause: async () => pauseRunningApp(await appStateRoot(settings)),
    clearWitnesses: async () => removeWitnesses(await appStateRoot(settings)),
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

module.exports = { INVENTREE, WIPE, clean, removeWitnesses }
