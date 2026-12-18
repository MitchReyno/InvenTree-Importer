'use strict'

// CI's frontend test run: each project on its own, so its elapsed time (import and setup
// included) can be gated and its coverage belongs to one level. Writes one merged JSON report and
// the elapsed times, and fails when any run fails. Given a coverage directory, each run also
// measures coverage into its part of it; given the kinds that are switched on as well, only the
// runs of those levels do. See TESTING.md, "Speed budgets" and "Coverage".
//
// It plans from the collection list (`vitest-collection.cjs --write`), so a project that should
// have files and has none fails before anything is timed, and a declared-empty one is skipped.
//
// Usage: node tooling/test-budgets/vitest-projects.cjs <output directory> <collection list>
//   [<coverage directory> [<kinds, a JSON list>]]

const { spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const { COVERAGE_DIRECTORY } = require('../test-coverage/config.cjs')
const { readKindList } = require('../test-coverage/kinds.cjs')
const { FRONTEND_DEADLINES, MEASURED, partDirectory } = require('../test-coverage/runs.cjs')
const { DECLARED_EMPTY, PROJECTS } = require('../test-placement/vitest-collection.cjs')

// Each run's projects; every project in PROJECTS is in exactly one.
const RUNS = [['unit'], ['unit-dom'], ['policy'], ['scripts'], ['component'], ['feature']]

const FRONTEND = join(__dirname, '../../frontend')

/** The Vitest arguments for one run of one or more projects, with coverage's deadlines if measured. */
function projectArguments(projects, reportFile, { measured = false } = {}) {
  const args = ['run']
  for (const project of projects) {
    args.push('--project', project)
  }
  args.push('--reporter=dot', '--reporter=json', `--outputFile.json=${reportFile}`)
  if (measured) {
    args.push(...FRONTEND_DEADLINES)
  }
  return args
}

/** The level and part a run belongs to: a run is one part of one level, or it is not measured. */
function measuredRun(projects) {
  for (const [level, { runs }] of Object.entries(MEASURED.frontend)) {
    const run = runs.find(({ project }) => project === projects[0])
    if (run && projects.length === 1) {
      return { level, part: run.part }
    }
  }
  throw new Error(`frontend ${projects.join(' and ')} is not one measured run`)
}

/** Where a run's coverage report goes. */
function coveragePart(coverage, projects) {
  const { level, part } = measuredRun(projects)

  return partDirectory(coverage, 'frontend', level, part)
}

/** Whether a run measures: it has a directory to report to and its level's kind is switched on. */
function isMeasured(coverage, kinds, projects) {
  return Boolean(coverage) && (kinds === null || kinds.includes(measuredRun(projects).level))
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

function main(outputDirectory, collectionList, coverage, kinds = null) {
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
    const measured = isMeasured(coverage, kinds, projects)
    const env = measured
      ? { ...process.env, [COVERAGE_DIRECTORY]: coveragePart(coverage, projects) }
      : process.env
    const run = spawnSync(vitest, projectArguments(projects, reportFile, { measured }), {
      cwd: FRONTEND,
      env,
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

module.exports = { RUNS, coveragePart, isMeasured, mergeReports, planRuns, projectArguments }

if (require.main === module) {
  const [outputDirectory, collectionList, coverage, kinds] = process.argv.slice(2)
  if (!outputDirectory || !collectionList) {
    console.error(
      'usage: node tooling/test-budgets/vitest-projects.cjs <output directory> <collection list> [<coverage directory> [<kinds>]]',
    )
    process.exitCode = 2
  } else {
    main(
      resolve(outputDirectory),
      resolve(collectionList),
      coverage && resolve(coverage),
      kinds === undefined ? null : readKindList(kinds, 'kinds'),
    )
  }
}
