'use strict'

// CI's frontend test run: the fast projects each on their own, so their elapsed time (import and
// setup included) can be gated. Component and feature share one run: apart, they lose the overlap
// that keeps the job near its old length. Writes one merged JSON report and the elapsed times, and
// fails when any run fails. See TESTING.md, "Speed budgets".
//
// It plans from the collection list (`vitest-collection.cjs --write`), so a project that should
// have files and has none fails before anything is timed, and a declared-empty one is skipped.
//
// Usage: node tooling/test-budgets/vitest-projects.cjs <output directory> <collection list>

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
  return args
}

/**
 * The runs to time, from the collection list's `{ file, projectName }` entries. Projects with no
 * files are left out: noted when declared empty, a problem otherwise.
 */
function planRuns(collected, { runs = RUNS, declaredEmpty = DECLARED_EMPTY } = {}) {
  const counts = new Map()
  for (const { projectName } of collected) {
    counts.set(projectName, (counts.get(projectName) ?? 0) + 1)
  }
  const planned = []
  const notes = []
  const problems = []
  for (const projects of runs) {
    const withFiles = projects.filter((project) => (counts.get(project) ?? 0) > 0)
    for (const project of projects.filter((project) => !withFiles.includes(project))) {
      if (declaredEmpty.has(project)) {
        notes.push(`frontend ${project}: no files, declared empty; not run`)
      } else {
        problems.push(`frontend ${project}: no files collected`)
      }
    }
    if (withFiles.length > 0) {
      planned.push(withFiles)
    }
  }
  return { planned, notes, problems }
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

function main(outputDirectory, collectionList) {
  const { planned, notes, problems } = planRuns(JSON.parse(readFileSync(collectionList, 'utf8')))
  for (const note of notes) {
    console.log(note)
  }
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(problem)
    }
    process.exitCode = 1
    return
  }
  mkdirSync(outputDirectory, { recursive: true })
  const vitest = join(FRONTEND, 'node_modules/.bin/vitest')
  const elapsed = {}
  const reports = []
  let failed = false
  for (const projects of planned) {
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
      console.error(`frontend ${name} wrote no report`)
      failed = true
    }
  }
  writeFileSync(join(outputDirectory, 'vitest.json'), JSON.stringify(mergeReports(reports)))
  writeFileSync(join(outputDirectory, 'elapsed.json'), `${JSON.stringify(elapsed, null, 2)}\n`)
  if (failed) {
    process.exitCode = 1
  }
}

module.exports = { RUNS, mergeReports, planRuns, projectArguments }

if (require.main === module) {
  const [outputDirectory, collectionList] = process.argv.slice(2)
  if (!outputDirectory || !collectionList) {
    console.error(
      'usage: node tooling/test-budgets/vitest-projects.cjs <output directory> <collection list>',
    )
    process.exitCode = 2
  } else {
    main(resolve(outputDirectory), resolve(collectionList))
  }
}
