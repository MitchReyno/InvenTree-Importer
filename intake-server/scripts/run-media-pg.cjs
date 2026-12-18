#!/usr/bin/env node
'use strict'

const { readdir } = require('node:fs/promises')
const { spawn } = require('node:child_process')
const { join, relative, resolve, sep } = require('node:path')
const { developmentAdmin } = require('#/dev/pg-identity.ts')
const { developmentEnvironment } = require('../../tooling/dev/environment.cjs')

const PACKAGE = resolve(__dirname, '..')
const LAUNCHER = resolve(__dirname, 'run-test-files.cjs')

// These database journeys still belong to all-pg even though they also launch processes.
const formerPg = new Set([
  'tests/agents/agent-effort.functional.test.ts',
  'src/agents/tools/image-tools.service.functional.test.ts',
  'src/agents/model-catalog/model-catalog.functional.test.ts',
  'tests/capture/capture-process.functional.test.ts',
  'src/dev/dev-effects-migration.functional.test.ts',
  'tests/execution/designation.functional.test.ts',
  'tests/execution/effects-cutover.functional.test.ts',
  'src/execution/executor.functional.test.ts',
  'tests/execution/supported-effects.functional.test.ts',
  'src/inbox/inbox.functional.test.ts',
  'src/inventory/inventory-credential-process.functional.test.ts',
  'src/live/live-bounds-process.functional.test.ts',
  'tests/media/batch-settings-journey.functional.test.ts',
  'src/media/media-admission.functional.test.ts',
  'tests/media/media-executor.functional.test.ts',
  'src/media/media-renditions.functional.test.ts',
  'tests/media/media-startup-authority.functional.test.ts',
  'src/media/media.functional.test.ts',
  'src/operations/effects-activation.functional.test.ts',
  'src/operations/operations.functional.test.ts',
  'tests/processing/lot-groups-more.functional.test.ts',
  'tests/processing/lot-groups.functional.test.ts',
  'src/processing/processing-media.functional.test.ts',
  'src/processing/processing-suggestions.functional.test.ts',
  'tests/processing/stage-preparation.functional.test.ts',
  'tests/records/record-effects.functional.test.ts',
  'src/review/manual.functional.test.ts',
  'src/agents/raw-output/storage.service.functional.test.ts',
  'tests/media/host-decoder.functional.test.ts',
  'src/media/media-backfill.functional.test.ts',
  'src/media/media-busy-decoder.functional.test.ts',
  'src/media/media-image-selection.functional.test.ts',
])
async function tierFiles(tier) {
  const files = []
  for (const root of ['src', 'tests']) {
    const entries = await readdir(join(PACKAGE, root), { recursive: true, withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const file = relative(PACKAGE, join(entry.parentPath, entry.name)).split(sep).join('/')
      if (tier === 'pg') {
        if (formerPg.has(file) || file.endsWith('.integration.test.ts')) {
          files.push(file)
        }
      } else if (
        !formerPg.has(file) &&
        file.endsWith(tier === 'serial' ? '.functional.serial.test.ts' : '.functional.test.ts')
      ) {
        files.push(file)
      }
    }
  }
  return files.sort()
}
const SUITES = {
  retention: 'src/media/media.functional.test.ts',
  renditions: 'src/media/media-renditions.functional.test.ts',
  backfill: 'src/media/media-backfill.functional.test.ts',
  inputs: 'src/media/media-input-scopes.integration.test.ts',
  research: 'tests/research/research.integration.test.ts',
  'research-processing': 'tests/research/research-processing.functional.test.ts',
  executor: 'tests/media/media-executor.functional.test.ts',
  browser: 'tests/fixtures/media-browser.ts',
  startup: 'tests/media/media-startup-authority.functional.test.ts',
  'all-pg': null,
  'all-process': null,
  'processing-browser': 'tests/fixtures/processing-browser.ts',
}

/** The files a suite runs. Serial process tests run after the parallel ones. */
async function suiteFiles(suite) {
  if (!Object.hasOwn(SUITES, suite)) {
    throw new Error('unknown_media_pg_suite')
  }
  if (suite === 'all-pg') {
    return tierFiles('pg')
  }
  if (suite === 'all-process') {
    return [...(await tierFiles('process')), ...(await tierFiles('serial'))]
  }
  return [SUITES[suite]]
}

/** Reuses retained helper credentials silently. Never starts, stops or migrates a service. */
async function main() {
  if (process.argv[2] === '--help') {
    console.log(
      'run-media-pg.cjs PATTERN SUITE. The pattern matches the whole name chain, including suite names.',
    )
    return
  }
  // `--list <suite>` prints the suite's files and runs nothing.
  if (process.argv[2] === '--list') {
    const listed = await suiteFiles(process.argv[3] ?? 'retention')
    process.stdout.write(`${listed.join('\n')}\n`)
    return
  }
  // TODO(#783): a test runner must not load root `.env`; only the state directory is needed.
  const settings = await developmentEnvironment(resolve(__dirname, '../..'))
  const url = await developmentAdmin({ INTAKE_DEV_STATE: settings.INTAKE_DEV_STATE })
  const environment = {
    PATH: process.env.PATH,
    INTAKE_TEST_ADMIN_URL: url.toString(),
    INTAKE_TEST_ALLOW_CREATE_DATABASE: 'owned-sandbox',
  }
  for (const imageSetting of ['INTAKE_MEDIA_DECODER_IMAGE', 'INTAKE_MEDIA_PROBE_IMAGE']) {
    if (process.env[imageSetting]) {
      environment[imageSetting] = process.env[imageSetting]
    }
  }
  const suite = process.argv[3] ?? 'retention'
  const selectedPattern = process.argv[2]
  const filter = selectedPattern ? [`--name-pattern=${selectedPattern}`] : []
  const browserSuite = suite === 'browser' || suite === 'processing-browser'
  const files = await suiteFiles(suite)
  if (files.length === 0) {
    throw new Error('owned_pg_test_suite_empty')
  }
  // Test files go through the launcher: one at a time, and with no database sweep on the shared
  // development server.
  const childArguments = browserSuite
    ? [require.resolve('tsx/cli'), ...files]
    : [LAUNCHER, '--no-sweep', '--concurrency=1', ...filter, '--', ...files]
  const child = spawn(process.execPath, childArguments, {
    cwd: PACKAGE,
    env: environment,
    stdio: 'inherit',
  })
  const code = await new Promise((resolveExit, reject) => {
    child.once('error', reject)
    child.once('close', resolveExit)
  })
  process.exitCode = code ?? 1
}

main().catch(() => {
  process.stderr.write('owned_media_pg_check_failed\n')
  process.exitCode = 1
})
