'use strict'

// CI's frontend test run: the fast projects each on their own, so their elapsed time (import and
// setup included) can be gated. Component and feature share one run: apart, they lose the overlap
// that keeps the job near its old length. Writes one merged JSON report and the elapsed times, and
// fails when any run fails. See TESTING.md, "Speed budgets".
//
// Usage: node tooling/test-budgets/vitest-projects.cjs <output directory>

const { spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const { DECLARED_EMPTY, PROJECTS } = require('../test-placement/vitest-collection.cjs')

// Each run's projects; every project in PROJECTS is in exactly one.
const RUNS = [['unit'], ['unit-dom'], ['policy'], ['scripts'], ['component', 'feature']]

const FRONTEND = join(__dirname, '../../frontend')

/** The Vitest arguments for one run of one or more projects. */
function projectArguments(projects, reportFile) {
  const args = ['run']
  for (const project of projects) {
    args.push('--project', project)
  }
  args.push('--reporter=dot', '--reporter=json', `--outputFile.json=${reportFile}`)
  if (projects.every((project) => DECLARED_EMPTY.has(project))) {
    args.push('--passWithNoTests')
  }
  return args
}

/** Merges per-project Vitest JSON reports into one, keeping every file's result. */
function mergeReports(reports) {
  return {
    numTotalTests: reports.reduce((sum, report) => sum + report.numTotalTests, 0),
    numPassedTests: reports.reduce((sum, report) => sum + report.numPassedTests, 0),
    numFailedTests: reports.reduce((sum, report) => sum + report.numFailedTests, 0),
    numPendingTests: reports.reduce((sum, report) => sum + report.numPendingTests, 0),
    success: reports.every((report) => report.success),
    testResults: reports.flatMap((report) => report.testResults),
  }
}

function main(outputDirectory) {
  mkdirSync(outputDirectory, { recursive: true })
  const vitest = join(FRONTEND, 'node_modules/.bin/vitest')
  const elapsed = {}
  const reports = []
  let failed = false
  for (const projects of RUNS) {
    const name = projects.join(' and ')
    const reportFile = join(outputDirectory, `vitest-${projects.join('-')}.json`)
    const started = process.hrtime.bigint()
    const run = spawnSync(vitest, projectArguments(projects, reportFile), {
      cwd: FRONTEND,
      stdio: 'inherit',
    })
    elapsed[`frontend ${name}`] = Number(process.hrtime.bigint() - started) / 1e9
    if (run.status !== 0) {
      console.error(`frontend ${name} failed (exit ${run.status})`)
      failed = true
    }
    try {
      reports.push(JSON.parse(readFileSync(reportFile, 'utf8')))
    } catch {
      // A project that collected nothing writes no report.
    }
  }
  writeFileSync(join(outputDirectory, 'vitest.json'), JSON.stringify(mergeReports(reports)))
  writeFileSync(join(outputDirectory, 'elapsed.json'), `${JSON.stringify(elapsed, null, 2)}\n`)
  if (failed) {
    process.exitCode = 1
  }
}

module.exports = { RUNS, mergeReports, projectArguments }

if (require.main === module) {
  const outputDirectory = process.argv[2]
  if (!outputDirectory) {
    console.error('usage: node tooling/test-budgets/vitest-projects.cjs <output directory>')
    process.exitCode = 2
  } else {
    main(resolve(outputDirectory))
  }
}
