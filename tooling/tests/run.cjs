'use strict'

// `pnpm test:tooling`: every tooling test, except those CI runs in a step of their own because
// they need a tool installed later or already have one. tooling-suite.test.mjs checks that each
// file runs exactly once in CI.

const { spawnSync } = require('node:child_process')
const { readdirSync } = require('node:fs')
const { join } = require('node:path')

const TESTS = __dirname

// File: the root script whose CI step runs it instead.
const OWN_STEP = {
  'formatting.test.mjs': 'test:formatting',
  'known-issues.test.cjs': 'test:known-issues',
  'openspec-overlap.test.mjs': 'test:openspec',
  'readability.test.mjs': 'test:readability',
  'unused-code.test.mjs': 'test:unused',
}

function toolingTests() {
  return readdirSync(TESTS)
    .filter((name) => /\.test\.(?:cjs|mjs)$/.test(name))
    .sort()
}

function suiteFiles() {
  return toolingTests().filter((name) => !(name in OWN_STEP))
}

module.exports = { OWN_STEP, suiteFiles, toolingTests }

if (require.main === module) {
  const files = suiteFiles().map((name) => join(TESTS, name))
  const run = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], {
    stdio: 'inherit',
  })
  process.exitCode = run.status ?? 1
}
