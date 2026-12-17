'use strict'

// The test runs that measure coverage: for each suite and level, the runs that make it up and
// the CI job that runs them. CI's test jobs and `pnpm coverage` both follow this table, and each
// run leaves its report in `coverage/<suite>/<level>/<part>/lcov.info`. See TESTING.md, "Coverage".

const { join } = require('node:path')

const { LEVELS, LEVEL_NAMES } = require('../test-obligations/levels.cjs')

// Coverage slows a run, so the frontend's time-sensitive cases get a longer deadline under it.
const FRONTEND_DEADLINES = ['--testTimeout=120000', '--hookTimeout=120000']

const SUITES = {
  frontend: { directory: 'frontend', package: '@invimport/frontend' },
  contracts: { directory: 'contracts', package: '@invimport/contracts' },
  'test-kit': { directory: 'test-kit', package: '@invimport/test-kit' },
  'media-decoder': { directory: 'media-decoder', package: '@invimport/media-decoder' },
  'intake-server': { directory: 'intake-server', package: '@invimport/intake-server' },
}

// The CI jobs that measure, by the name the Coverage job is given each one's result under, with
// the changed-paths group that selects the job.
const JOBS = {
  frontend: { name: 'Test / Frontend', group: 'frontend' },
  packages: { name: 'Test / Packages and tooling', group: 'intake' },
  'intake-unit': { name: 'Intake Tests / Unit', group: 'intake' },
  'intake-policy': { name: 'Intake Tests / Policy', group: 'intake' },
}
const GROUPS = [...new Set(Object.values(JOBS).map((job) => job.group))]

/** One run of a package script that runs exactly the level's projects. */
function script(name) {
  return [{ part: 'tests', script: name }]
}

/** One run for each of the level's projects, as the frontend's test job times them. */
function eachProject(suite, level) {
  return LEVELS[suite][level].map((project) => ({ part: project, project }))
}

const byScript = (job, other = 'test:other') => ({
  unit: { job, runs: script('test:unit') },
  other: { job, runs: script(other) },
})

const MEASURED = {
  frontend: {
    unit: { job: 'frontend', runs: eachProject('frontend', 'unit') },
    other: { job: 'frontend', runs: eachProject('frontend', 'other') },
  },
  contracts: byScript('packages'),
  'test-kit': byScript('packages'),
  'media-decoder': byScript('packages'),
  'intake-server': {
    unit: { job: 'intake-unit', runs: script('test:unit') },
    other: { job: 'intake-policy', runs: script('test:policy') },
  },
}

/** The Coveralls flag one suite's level uploads under. */
function flagOf(suite, level) {
  return `${suite}-${level}`
}

/** Every suite and level that is measured, in table order. */
function measuredLevels(suites = Object.keys(SUITES)) {
  return suites.flatMap((suite) => LEVEL_NAMES.map((level) => ({ suite, level })))
}

/** Where one run's report goes, under the coverage directory. */
function partDirectory(coverage, suite, level, part) {
  return join(coverage, suite, level, part)
}

module.exports = {
  FRONTEND_DEADLINES,
  GROUPS,
  JOBS,
  MEASURED,
  SUITES,
  flagOf,
  measuredLevels,
  partDirectory,
}
