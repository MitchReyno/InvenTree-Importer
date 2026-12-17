'use strict'

// `pnpm coverage`: runs each chosen suite's projects with coverage on, one run per level, leaves
// each run's lcov report in `coverage/<suite>/<level>/lcov.info`, and prints one table of totals.
// Every run happens even when an earlier one fails. See TESTING.md, "Coverage".
//
// Usage: node tooling/test-coverage/run.cjs [--tolerate-test-failures] [--summary-file <path>] [suite...]

const { spawnSync } = require('node:child_process')
const { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')

const { LEVELS, LEVEL_NAMES } = require('../test-obligations/levels.cjs')

const ROOT = join(__dirname, '../..')
const COVERAGE = join(ROOT, 'coverage')

// Coverage slows a run, so the frontend's time-sensitive cases get a longer deadline under it.
const FRONTEND_DEADLINES = ['--testTimeout=120000', '--hookTimeout=120000']

// Each suite's package and what its Vitest runs take besides the level's projects.
const SUITES = {
  frontend: {
    directory: 'frontend',
    package: '@invimport/frontend',
    arguments: FRONTEND_DEADLINES,
  },
  contracts: { directory: 'contracts', package: '@invimport/contracts', arguments: [] },
  'test-kit': { directory: 'test-kit', package: '@invimport/test-kit', arguments: [] },
  'media-decoder': {
    directory: 'media-decoder',
    package: '@invimport/media-decoder',
    arguments: [],
  },
  'intake-server': {
    directory: 'intake-server',
    package: '@invimport/intake-server',
    arguments: [],
  },
}

/** The Coveralls flag one suite's level uploads under. */
function flagOf(suite, level) {
  return `${suite}-${level}`
}

/** Every suite and level the command measures, in table order. */
function measuredRuns(suites = Object.keys(SUITES)) {
  return suites.flatMap((suite) => LEVEL_NAMES.map((level) => ({ suite, level })))
}

const USAGE =
  'usage: pnpm coverage [--tolerate-test-failures] [--summary-file <path>] [suite...]\n' +
  `suites: ${Object.keys(SUITES).join(', ')}\n`

/** The chosen suites in table order, every suite when none is named, and the flags. */
function parseArguments(argv) {
  const named = new Set()
  let tolerateTestFailures = false
  let summaryFile = null
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--tolerate-test-failures') {
      tolerateTestFailures = true
    } else if (argument === '--summary-file') {
      summaryFile = argv[index + 1]
      index += 1
      if (!summaryFile || summaryFile.startsWith('-')) {
        throw new Error('--summary-file needs a path')
      }
    } else if (argument.startsWith('-')) {
      throw new Error(`unknown option ${argument}`)
    } else if (!Object.hasOwn(SUITES, argument)) {
      throw new Error(`unknown suite ${argument}`)
    } else {
      named.add(argument)
    }
  }
  const suites = Object.keys(SUITES).filter((suite) => named.size === 0 || named.has(suite))

  return { suites, tolerateTestFailures, summaryFile }
}

const COUNTS = {
  LF: ['lines', 'found'],
  LH: ['lines', 'hit'],
  FNF: ['functions', 'found'],
  FNH: ['functions', 'hit'],
  BRF: ['branches', 'found'],
  BRH: ['branches', 'hit'],
}

function noCounts() {
  return {
    lines: { found: 0, hit: 0 },
    functions: { found: 0, hit: 0 },
    branches: { found: 0, hit: 0 },
  }
}

/**
 * Sums an lcov report's per-file summary records. A record counts once it is complete, so one
 * cut off before its `end_of_record` adds nothing.
 */
function lcovTotals(text) {
  const totals = { files: 0, ...noCounts() }
  let record = noCounts()
  for (const line of text.split('\n')) {
    const split = line.indexOf(':')
    const key = line.slice(0, split)
    if (line === 'end_of_record') {
      totals.files += 1
      for (const kind of Object.keys(record)) {
        totals[kind].found += record[kind].found
        totals[kind].hit += record[kind].hit
      }
      record = noCounts()
    } else if (Object.hasOwn(COUNTS, key)) {
      const [kind, count] = COUNTS[key]
      record[kind][count] += Number(line.slice(split + 1))
    }
  }

  return totals
}

/** The key and value of an lcov line: `DA:3,1` is `['DA', '3,1']`. */
function lcovField(line) {
  const split = line.indexOf(':')
  return [line.slice(0, split), line.slice(split + 1)]
}

function addHits(hits, key, count) {
  hits.set(key, (hits.get(key) ?? 0) + count)
}

/** Adds one complete lcov record's line, function and branch hits to its file's. */
function addRecord(files, name, record) {
  if (!files.has(name)) {
    files.set(name, { lines: new Map(), functions: new Map(), branches: new Map() })
  }
  const file = files.get(name)
  for (const [key, value] of record) {
    if (key === 'DA') {
      const [line, hits] = value.split(',')
      addHits(file.lines, line, Number(hits))
    } else if (key === 'FN') {
      addHits(file.functions, value.slice(value.indexOf(',') + 1), 0)
    } else if (key === 'FNDA') {
      const split = value.indexOf(',')
      addHits(file.functions, value.slice(split + 1), Number(value.slice(0, split)))
    } else if (key === 'BRDA') {
      const split = value.lastIndexOf(',')
      const taken = value.slice(split + 1)
      addHits(file.branches, value.slice(0, split), taken === '-' ? 0 : Number(taken))
    }
  }
}

/**
 * The totals of several lcov reports of the same source taken together: a line, function or
 * branch counts once, and is hit when any report hit it. These are a suite's figures over its
 * levels, and what Coveralls shows for a build that every level uploads to.
 */
function mergedTotals(texts) {
  const files = new Map()
  for (const text of texts) {
    let name = null
    let record = []
    for (const line of text.split('\n')) {
      if (line.startsWith('SF:')) {
        name = line.slice(3)
        record = []
      } else if (line === 'end_of_record' && name !== null) {
        addRecord(files, name, record)
        name = null
      } else if (name !== null) {
        record.push(lcovField(line))
      }
    }
  }
  const totals = { files: files.size, ...noCounts() }
  for (const file of files.values()) {
    for (const kind of ['lines', 'functions', 'branches']) {
      totals[kind].found += file[kind].size
      totals[kind].hit += [...file[kind].values()].filter((hits) => hits > 0).length
    }
  }

  return totals
}

/**
 * One level's report under `directory`: its text and totals. Null when the run wrote none, or one
 * with no complete source record: a run that collected nothing still leaves the reporter's empty
 * file, which is removed so that nothing uploads it.
 */
function readReport(directory, suite, level) {
  const report = join(directory, suite, level, 'lcov.info')
  if (!existsSync(report)) {
    return null
  }
  const text = readFileSync(report, 'utf8')
  const totals = lcovTotals(text)
  if (totals.files === 0) {
    rmSync(report)
    return null
  }

  return { text, totals }
}

function readTotals(directory, suite, level) {
  return readReport(directory, suite, level)?.totals ?? null
}

function share({ found, hit }) {
  if (found === 0) {
    return '–'
  }

  return `${((hit / found) * 100).toFixed(1)}% (${hit}/${found})`
}

function addCounts(sum, { found, hit }) {
  sum.found += found
  sum.hit += hit
}

/**
 * The Markdown table: a row for each suite's level, a row for the suite over its levels where
 * `suiteTotals` has one, and the total over the suites. Failed and missing runs are named below.
 */
function renderSummary(results, suiteTotals = {}) {
  const total = lcovTotals('')
  const row = (suite, level, tests, totals) =>
    `| ${suite} | ${level} | ${tests} | ${totals.files} | ${share(totals.lines)} | ${share(totals.functions)} | ${share(totals.branches)} |`
  const rows = []
  const suites = [...new Set(results.map((result) => result.suite))]
  for (const suite of suites) {
    for (const { level, passed, totals } of results.filter((result) => result.suite === suite)) {
      const tests = passed ? 'passed' : 'failed'
      rows.push(
        totals === null
          ? `| ${suite} | ${level} | ${tests} | no report | – | – | – |`
          : row(suite, level, tests, totals),
      )
    }
    const together = suiteTotals[suite]
    if (together) {
      total.files += together.files
      addCounts(total.lines, together.lines)
      addCounts(total.functions, together.functions)
      addCounts(total.branches, together.branches)
      rows.push(row(suite, '**all**', '', together))
    }
  }
  const lines = [
    '### Coverage',
    '',
    '| Suite | Level | Tests | Files | Lines | Functions | Branches |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    row('**Total**', '', '', total),
    '',
  ]
  const named = ({ suite, level }) => `${suite} (${level})`
  const failed = results.filter((result) => !result.passed).map(named)
  if (failed.length > 0) {
    lines.push(
      `Tests failed under coverage in ${failed.join(', ')}; those figures are incomplete.`,
      '',
    )
  }
  const missing = results.filter((result) => result.totals === null).map(named)
  if (missing.length > 0) {
    lines.push(`No report from ${missing.join(', ')}.`, '')
  }

  return lines.join('\n')
}

/** Failed tests fail the run unless tolerated. A run that left no report always fails it. */
function exitCode(results, { tolerateTestFailures }) {
  if (results.some((result) => result.totals === null)) {
    return 1
  }
  if (!tolerateTestFailures && results.some((result) => !result.passed)) {
    return 1
  }

  return 0
}

/** Runs one level's projects of a suite into an emptied report directory; true when they passed. */
function runLevel(suite, level) {
  const { package: packageName, arguments: suiteArguments } = SUITES[suite]
  rmSync(join(COVERAGE, suite, level), { recursive: true, force: true })
  mkdirSync(join(COVERAGE, suite, level), { recursive: true })
  const projects = LEVELS[suite][level].flatMap((project) => ['--project', project])
  const run = spawnSync(
    'pnpm',
    [
      '--filter',
      packageName,
      'exec',
      'vitest',
      'run',
      '--coverage',
      // Relative to the package directory the run starts in, so no checkout path is expanded.
      `--coverage.reportsDirectory=../coverage/${suite}/${level}`,
      ...projects,
      ...suiteArguments,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  )

  return run.status === 0
}

function main(argv) {
  let options
  try {
    options = parseArguments(argv)
  } catch (error) {
    process.stderr.write(`coverage: ${error.message}\n${USAGE}`)
    return 2
  }
  const results = []
  const suiteTotals = {}
  for (const suite of options.suites) {
    // Reports left by an earlier layout or run are not this run's.
    rmSync(join(COVERAGE, suite), { recursive: true, force: true })
    const texts = []
    for (const level of LEVEL_NAMES) {
      const passed = runLevel(suite, level)
      const report = readReport(COVERAGE, suite, level)
      results.push({ suite, level, passed, totals: report?.totals ?? null })
      if (report) {
        texts.push(report.text)
      }
    }
    if (texts.length > 0) {
      suiteTotals[suite] = mergedTotals(texts)
    }
  }
  const summary = renderSummary(results, suiteTotals)
  process.stdout.write(`\n${summary}\nReports: coverage/<suite>/<level>/lcov.info\n`)
  if (options.summaryFile) {
    appendFileSync(options.summaryFile, `${summary}\n`)
  }

  return exitCode(results, options)
}

module.exports = {
  SUITES,
  exitCode,
  flagOf,
  lcovTotals,
  measuredRuns,
  mergedTotals,
  parseArguments,
  readTotals,
  renderSummary,
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
