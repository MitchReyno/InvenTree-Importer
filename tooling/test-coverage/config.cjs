'use strict'

// A Node package's Vitest coverage settings. A test run measures coverage when TEST_COVERAGE_DIR
// names the directory its report goes in; with it unset, the run is unchanged. The frontend's
// config repeats this, because the image that builds the UI holds no tooling.
// See TESTING.md, "Coverage".

const { coverageGlobs } = require('../test-obligations/inventory.cjs')

const COVERAGE_DIRECTORY = 'TEST_COVERAGE_DIR'

function coverageConfig(packageName, env = process.env) {
  const directory = env[COVERAGE_DIRECTORY]
  return {
    provider: 'v8',
    enabled: Boolean(directory),
    // Every source file counts, including those no test loads.
    ...coverageGlobs(packageName),
    reporter: ['lcovonly'],
    ...(directory ? { reportsDirectory: directory } : {}),
    // The directory comes from the environment, so Vitest is never left to empty it.
    clean: false,
    // A failing run still reports what its passing tests ran.
    reportOnFailure: true,
  }
}

module.exports = { COVERAGE_DIRECTORY, coverageConfig }
