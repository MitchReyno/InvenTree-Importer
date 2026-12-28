#!/usr/bin/env node
// Runs the local write qualification against the `pnpm dev` that is running, which must be
// writing to the local development InvenTree. The program itself refuses anything else.

const { spawnSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const { developmentEnvironment } = require('./environment.cjs')
const { DevelopmentSettingsError, settingsRefusalLines } = require('./settings.cjs')
const { appStateRoot } = require('./wipe-batches.cjs')

const repository = resolve(__dirname, '../..')

/** Only the local stack is qualified, so its app is looked for whatever `.env` chooses. */
function qualificationSettings(settings) {
  // The mock's switch wins over the local one when it is on.
  return { ...settings, INTAKE_USE_MOCK_INVENTREE: 'false', INTAKE_USE_LOCAL_INVENTREE: 'true' }
}

/** What the program is given: where the app's private state is, and no other setting. */
function qualificationEnvironment(settings, root) {
  const names = ['PATH', 'HOME', 'INTAKE_DEV_STATE', 'DOCKER_BIN', 'DOCKER_HOST', 'DOCKER_CONTEXT']
  const kept = names.filter((name) => settings[name]).map((name) => [name, settings[name]])
  return { ...Object.fromEntries(kept), INTAKE_APP_STATE: root }
}

async function main() {
  const settings = qualificationSettings(await developmentEnvironment(repository))
  const env = qualificationEnvironment(settings, await appStateRoot(settings))
  const args = ['--import', 'tsx', 'src/dev/qualification/qualify-main.ts']
  const cwd = join(repository, 'intake-server')
  process.exitCode = spawnSync(process.execPath, args, { cwd, env, stdio: 'inherit' }).status ?? 1
}

if (require.main === module) {
  main().catch((error) => {
    const lines =
      error instanceof DevelopmentSettingsError ? settingsRefusalLines(error) : [error.message]
    process.stderr.write(`${lines.join('\n')}\n`)
    process.exitCode = 1
  })
}

module.exports = { qualificationEnvironment, qualificationSettings }
