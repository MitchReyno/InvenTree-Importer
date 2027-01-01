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
//   [<coverage directory> [<kinds, a JSON list>]] [--only <project>]... [--except <project>]...
//   [--shard <index>/<count>]
// `--only` runs just those projects; `--except` runs every project but those. A CI job that
// owns one subset still plans from the full collection list. `--shard` runs that part of each
// project's files.

const { spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const { COVERAGE_DIRECTORY } = require('../test-coverage/config.cjs')
const { readKindList } = require('../test-coverage/kinds.cjs')
const { MEASURED, partDirectory } = require('../test-coverage/runs.cjs')
const { DECLARED_EMPTY, PROJECTS } = require('../test-placement/vitest-collection.cjs')

// Each run's projects; every project in PROJECTS is in exactly one.
const RUNS = [['unit'], ['unit-dom'], ['policy'], ['scripts'], ['component'], ['feature']]

const FRONTEND = join(__dirname, '../../frontend')

/** The Vitest arguments for one run of one or more projects, or of one shard of their files. */
function projectArguments(projects, reportFile, shard = null) {
  const args = ['run']
  for (const project of projects) {
    args.push('--project', project)
  }
  args.push('--reporter=dot', '--reporter=json', `--outputFile.json=${reportFile}`)
  if (shard) {
    args.push(`--shard=${shard}`)
  }
  return args
}

/** The level and part a run belongs to: a run is one part of one level, or it is not measured. */
function measuredRun(projects, shard = null) {
  for (const [level, { runs }] of Object.entries(MEASURED.frontend)) {
    const run = runs.find(
      (candidate) => candidate.project === projects[0] && (candidate.shard ?? null) === shard,
    )
    if (run && projects.length === 1) {
      return { level, part: run.part }
    }
  }
  const named = `frontend ${projects.join(' and ')}${shard ? ` ${shard}` : ''}`
  throw new Error(`${named} is not one measured run`)
}

/** Where a run's coverage report goes. */
function coveragePart(coverage, projects, shard = null) {
  const { level, part } = measuredRun(projects, shard)

  return partDirectory(coverage, 'frontend', level, part)
}

/** Whether a run measures: it has a directory to report to and its level's kind is switched on. */
function isMeasured(coverage, kinds, projects, shard = null) {
  return Boolean(coverage) && (kinds === null || kinds.includes(measuredRun(projects, shard).level))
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

/** The CI runs a job asked for: every run, only the named projects, or every run but those. */
function selectedRuns({ only = [], except = [], runs = RUNS } = {}) {
  if (only.length > 0 && except.length > 0) {
    throw new Error('use --only or --except, not both')
  }
  const named = only.length > 0 ? only : except
  for (const project of named) {
    if (!PROJECTS.includes(project)) {
      throw new Error(`unknown project ${project}`)
    }
  }
  if (only.length > 0) {
    return runs.filter((projects) => projects.every((project) => only.includes(project)))
  }
  if (except.length > 0) {
    return runs.filter((projects) => projects.every((project) => !except.includes(project)))
  }
  return runs
}

const USAGE =
  'usage: node tooling/test-budgets/vitest-projects.cjs <output directory> <collection list> [<coverage directory> [<kinds>]] [--only <project>]... [--except <project>]... [--shard <index>/<count>]'

/** `<index>/<count>` as it was given, once it names a shard that exists. */
function readShard(value) {
  const [, index, count] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value ?? '') ?? []
  if (!index || Number(index) > Number(count)) {
    throw new Error('--shard needs <index>/<count>')
  }
  return value
}

/** Positional runner arguments, then optional project names and a shard. */
function parseCli(argv) {
  const positional = []
  const only = []
  const except = []
  let shard = null
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--only' || argument === '--except') {
      const project = argv[index + 1]
      if (!project || project.startsWith('-')) {
        throw new Error(`${argument} needs a project name`)
      }
      if (argument === '--only') {
        only.push(project)
      } else {
        except.push(project)
      }
      index += 1
    } else if (argument === '--shard') {
      shard = readShard(argv[index + 1])
      index += 1
    } else if (argument.startsWith('-')) {
      throw new Error(`unknown option ${argument}`)
    } else {
      positional.push(argument)
    }
  }
  const [outputDirectory, collectionList, coverage, kinds] = positional
  if (!outputDirectory || !collectionList || positional.length > 4) {
    throw new Error(USAGE)
  }
  return {
    outputDirectory,
    collectionList,
    coverage,
    kinds,
    runs: selectedRuns({ only, except }),
    shard,
  }
}

/**
 * Runs each planned set of projects in turn, writes their merged report and their times for
 * `timings.cjs`, and returns the names of those that failed.
 */
function timeProjects(outputDirectory, planned, start) {
  const elapsed = {}
  const failed = []
  const reports = []
  for (const projects of planned) {
    const name = `frontend ${projects.join(' and ')}`
    const started = process.hrtime.bigint()
    const { status, reportFile } = start(projects)
    elapsed[name] = Number(process.hrtime.bigint() - started) / 1e9
    let report = null
    try {
      report = JSON.parse(readFileSync(reportFile, 'utf8'))
      reports.push(report)
    } catch {
      console.error(`${name} wrote no report`)
    }
    if (status !== 0) {
      console.error(`${name} failed (exit ${status})`)
    }
    if (status !== 0 || report === null) {
      failed.push(name)
    }
  }
  writeFileSync(join(outputDirectory, 'vitest.json'), JSON.stringify(mergeReports(reports)))
  writeFileSync(
    join(outputDirectory, 'elapsed.json'),
    `${JSON.stringify({ elapsed, failed }, null, 2)}\n`,
  )
  return failed
}

function main(outputDirectory, collectionList, coverage, kinds = null, runs = RUNS, shard = null) {
  const { planned, notes, problems } = planRuns(JSON.parse(readFileSync(collectionList, 'utf8')), {
    runs,
  })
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
  const failed = timeProjects(outputDirectory, planned, (projects) => {
    const reportFile = join(outputDirectory, `vitest-${projects.join('-')}.json`)
    const measured = isMeasured(coverage, kinds, projects, shard)
    const env = measured
      ? { ...process.env, [COVERAGE_DIRECTORY]: coveragePart(coverage, projects, shard) }
      : process.env
    const { status } = spawnSync(vitest, projectArguments(projects, reportFile, shard), {
      cwd: FRONTEND,
      env,
      stdio: 'inherit',
    })
    return { status, reportFile }
  })
  if (failed.length > 0) {
    process.exitCode = 1
  }
}

module.exports = {
  RUNS,
  coveragePart,
  isMeasured,
  mergeReports,
  parseCli,
  planRuns,
  projectArguments,
  selectedRuns,
  timeProjects,
}

if (require.main === module) {
  try {
    const options = parseCli(process.argv.slice(2))
    main(
      resolve(options.outputDirectory),
      resolve(options.collectionList),
      options.coverage && resolve(options.coverage),
      options.kinds === undefined ? null : readKindList(options.kinds, 'kinds'),
      options.runs,
      options.shard,
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
