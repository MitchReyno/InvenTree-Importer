'use strict'

// The test runs that measure coverage: for each suite and level, the runs that make it up and
// the CI job that runs them. CI's test jobs and `pnpm coverage` both follow this table, and each
// run leaves its report in `coverage/<suite>/<level>/<part>/lcov.info`. See TESTING.md, "Coverage".

const { join } = require('node:path')

const { LEVELS } = require('../test-obligations/levels.cjs')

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
  'intake-integration': { name: 'Intake Tests / Integration', group: 'intake' },
  'intake-functional': { name: 'Intake Tests / Functional', group: 'intake' },
}
const GROUPS = [...new Set(Object.values(JOBS).map((job) => job.group))]

/** One run of a package script that runs exactly the level's projects. */
function script(name) {
  return [{ part: 'tests', script: name }]
}

/** Frontend projects that CI splits over shards, by how many. */
const SHARDED_PROJECTS = { component: 2 }

/** The runs of one frontend project: one, or one for each of its shards. */
function projectRuns(project) {
  const count = SHARDED_PROJECTS[project]
  if (count === undefined) {
    return [{ part: project, project }]
  }

  return Array.from({ length: count }, (_, index) => ({
    part: `${project}-${index + 1}`,
    project,
    shard: `${index + 1}/${count}`,
  }))
}

/** The runs of each of the level's projects, as the frontend's test jobs time them. */
function eachProject(suite, level) {
  return LEVELS[suite][level].flatMap(projectRuns)
}

/** One run for each shard of a script, as its CI job's matrix runs them. */
function shards(name, count) {
  return Array.from({ length: count }, (_, index) => ({
    part: `shard-${index + 1}`,
    script: name,
    shard: `${index + 1}/${count}`,
  }))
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
    unit: { job: 'intake-unit', runs: shards('test:unit', 2) },
    other: { job: 'intake-policy', runs: script('test:policy') },
    // The tiers that need PostgreSQL and real processes run whole only in CI, so `pnpm coverage`
    // leaves them out. A level names its projects here, since the levels table has none for it.
    integration: {
      job: 'intake-integration',
      ciOnly: true,
      projects: ['integration'],
      runs: shards('test:pg', 4),
    },
    functional: {
      job: 'intake-functional',
      ciOnly: true,
      projects: ['functional', 'functional-serial'],
      runs: [
        ...shards('test:functional:parallel', 4),
        { part: 'serial', script: 'test:functional:serial' },
      ],
    },
  },
}

/** The Coveralls flag one suite's level uploads under. */
function flagOf(suite, level) {
  return `${suite}-${level}`
}

/** Every suite and level that is measured, in table order; `ci: false` leaves out CI's own. */
function measuredLevels(suites = Object.keys(SUITES), { ci = true } = {}) {
  return suites.flatMap((suite) =>
    Object.entries(MEASURED[suite])
      .filter(([, level]) => ci || !level.ciOnly)
      .map(([level]) => ({ suite, level })),
  )
}

/** Where one run's report goes, under the coverage directory. */
function partDirectory(coverage, suite, level, part) {
  return join(coverage, suite, level, part)
}

module.exports = {
  GROUPS,
  JOBS,
  MEASURED,
  SUITES,
  flagOf,
  measuredLevels,
  partDirectory,
}
