'use strict'

// `pnpm coverage`: runs each chosen suite with coverage on, leaves its lcov report in
// `coverage/<suite>/lcov.info`, and prints one table of totals. Every suite runs even when an
// earlier one fails. See TESTING.md, "Coverage".
//
// Usage: node tooling/test-coverage/run.cjs [--tolerate-test-failures] [--summary-file <path>] [suite...]

const { spawnSync } = require('node:child_process')
const { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')

const ROOT = join(__dirname, '../..')
const COVERAGE = join(ROOT, 'coverage')

// Each suite's package, the script that honours COVERAGE_DIR, and its Coveralls flag.
const SUITES = {
  frontend: {
    directory: 'frontend',
    package: '@invimport/frontend',
    script: 'test:coverage',
    flag: 'frontend',
  },
  contracts: {
    directory: 'contracts',
    package: '@invimport/contracts',
    script: 'test',
    flag: 'contracts',
  },
  'test-kit': {
    directory: 'test-kit',
    package: '@invimport/test-kit',
    script: 'test',
    flag: 'test-kit',
  },
  'media-decoder': {
    directory: 'media-decoder',
    package: '@invimport/media-decoder',
    script: 'test',
    flag: 'media-decoder',
  },
  'intake-server': {
    directory: 'intake-server',
    package: '@invimport/intake-server',
    script: 'test',
    flag: 'intake-server-unit',
  },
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

/**
 * A suite's totals from its report under `directory`. Null when it wrote none, or one with no
 * complete source record: a run that collected nothing still leaves the reporter's empty file,
 * which is removed so that nothing uploads it.
 */
function readTotals(directory, suite) {
  const report = join(directory, suite, 'lcov.info')
  if (!existsSync(report)) {
    return null
  }
  const totals = lcovTotals(readFileSync(report, 'utf8'))
  if (totals.files === 0) {
    rmSync(report)
    return null
  }

  return totals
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

/** The Markdown table of each suite's totals, with failed and missing suites named below it. */
function renderSummary(results) {
  const total = lcovTotals('')
  const rows = []
  for (const { suite, passed, totals } of results) {
    const tests = passed ? 'passed' : 'failed'
    if (totals === null) {
      rows.push(`| ${suite} | ${tests} | no report | – | – | – |`)
      continue
    }
    total.files += totals.files
    addCounts(total.lines, totals.lines)
    addCounts(total.functions, totals.functions)
    addCounts(total.branches, totals.branches)
    rows.push(
      `| ${suite} | ${tests} | ${totals.files} | ${share(totals.lines)} | ${share(totals.functions)} | ${share(totals.branches)} |`,
    )
  }
  const lines = [
    '### Coverage',
    '',
    '| Suite | Tests | Files | Lines | Functions | Branches |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    `| **Total** |  | ${total.files} | ${share(total.lines)} | ${share(total.functions)} | ${share(total.branches)} |`,
    '',
  ]
  const failed = results.filter((result) => !result.passed).map((result) => result.suite)
  if (failed.length > 0) {
    lines.push(
      `Tests failed under coverage in ${failed.join(', ')}; those figures are incomplete.`,
      '',
    )
  }
  const missing = results.filter((result) => result.totals === null).map((result) => result.suite)
  if (missing.length > 0) {
    lines.push(`No report from ${missing.join(', ')}.`, '')
  }

  return lines.join('\n')
}

/** Failed tests fail the run unless tolerated. A suite with no report always fails it. */
function exitCode(results, { tolerateTestFailures }) {
  if (results.some((result) => result.totals === null)) {
    return 1
  }
  if (!tolerateTestFailures && results.some((result) => !result.passed)) {
    return 1
  }

  return 0
}

/** Runs one suite's script into an emptied report directory; true when its tests passed. */
function runSuite(suite) {
  const { package: packageName, script } = SUITES[suite]
  rmSync(join(COVERAGE, suite), { recursive: true, force: true })
  // Node's lcov reporter does not create its destination's directory.
  mkdirSync(join(COVERAGE, suite), { recursive: true })
  const run = spawnSync('pnpm', ['--filter', packageName, 'run', script], {
    cwd: ROOT,
    stdio: 'inherit',
    // Relative to the package directory each script runs in, so no checkout path is expanded by sh.
    env: { ...process.env, COVERAGE_DIR: '../coverage' },
  })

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
  for (const suite of options.suites) {
    const passed = runSuite(suite)
    results.push({ suite, passed, totals: readTotals(COVERAGE, suite) })
  }
  const summary = renderSummary(results)
  process.stdout.write(`\n${summary}\nReports: coverage/<suite>/lcov.info\n`)
  if (options.summaryFile) {
    appendFileSync(options.summaryFile, `${summary}\n`)
  }

  return exitCode(results, options)
}

module.exports = { SUITES, exitCode, lcovTotals, parseArguments, readTotals, renderSummary }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
