#!/usr/bin/env node
'use strict'

const { readdir } = require('node:fs/promises')
const { spawn } = require('node:child_process')
const { existsSync } = require('node:fs')
const { join, relative, resolve, sep } = require('node:path')
const { developmentAdmin } = require('#/dev/pg-identity.ts')
const { developmentEnvironment } = require('../../tooling/dev/environment.cjs')

const PACKAGE = resolve(__dirname, '..')

/** Every test file of one tier, `tests/<kind>/<tier>/**`, as package-relative paths in order. */
async function tierFiles(tier) {
  const kinds = await readdir(join(PACKAGE, 'tests'), { withFileTypes: true })
  const files = []
  for (const kind of kinds) {
    const directory = join('tests', kind.name, tier)
    if (!kind.isDirectory() || !existsSync(join(PACKAGE, directory))) {
      continue
    }
    const entries = await readdir(join(PACKAGE, directory), {
      recursive: true,
      withFileTypes: true,
    })
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.test.ts')) {
        files.push(relative(PACKAGE, join(entry.parentPath, entry.name)).split(sep).join('/'))
      }
    }
  }
  return files.sort()
}

const SUITES = {
  retention: 'tests/functional/pg/media/media.test.ts',
  renditions: 'tests/functional/pg/media/media-renditions.test.ts',
  backfill: 'tests/integration/pg/media/media-backfill.test.ts',
  inputs: 'tests/integration/pg/media/media-input-scopes.test.ts',
  research: 'tests/functional/pg/research/research.test.ts',
  'research-processing': 'tests/system/process/research/research-processing.test.ts',
  executor: 'tests/functional/pg/media/media-executor.test.ts',
  browser: 'tests/fixtures/media-browser.ts',
  startup: 'tests/functional/pg/media/media-startup-authority.test.ts',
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
  const testOptions = selectedPattern ? ['--test-name-pattern', selectedPattern] : []
  const browserSuite = suite === 'browser' || suite === 'processing-browser'
  const files = await suiteFiles(suite)
  if (files.length === 0) {
    throw new Error('owned_pg_test_suite_empty')
  }
  const childArguments = browserSuite
    ? [require.resolve('tsx/cli'), ...files]
    : [require.resolve('tsx/cli'), '--test', '--test-concurrency=1', ...testOptions, ...files]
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
