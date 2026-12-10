'use strict'

// CI's frontend test run: each Vitest project on its own, so its elapsed time (import and setup
// included) can be gated. Writes one merged JSON report and the elapsed times, and fails when any
// project fails. See TESTING.md, "Speed budgets".
//
// Usage: node tooling/test-budgets/vitest-projects.cjs <output directory>

const { spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const { DECLARED_EMPTY, PROJECTS } = require('../test-placement/vitest-collection.cjs')

const FRONTEND = join(__dirname, '../../frontend')

/** The Vitest arguments for one project's run. */
function projectArguments(project, reportFile) {
  const args = [
    'run',
    '--project',
    project,
    '--reporter=dot',
    '--reporter=json',
    `--outputFile.json=${reportFile}`,
  ]
  if (DECLARED_EMPTY.has(project)) {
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
  for (const project of PROJECTS) {
    const reportFile = join(outputDirectory, `vitest-${project}.json`)
    const started = process.hrtime.bigint()
    const run = spawnSync(vitest, projectArguments(project, reportFile), {
      cwd: FRONTEND,
      stdio: 'inherit',
    })
    elapsed[`frontend ${project}`] = Number(process.hrtime.bigint() - started) / 1e9
    if (run.status !== 0) {
      console.error(`frontend project ${project} failed (exit ${run.status})`)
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

module.exports = { mergeReports, projectArguments }

if (require.main === module) {
  const outputDirectory = process.argv[2]
  if (!outputDirectory) {
    console.error('usage: node tooling/test-budgets/vitest-projects.cjs <output directory>')
    process.exitCode = 2
  } else {
    main(resolve(outputDirectory))
  }
}
