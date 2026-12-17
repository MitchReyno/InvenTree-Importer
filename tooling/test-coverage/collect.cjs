'use strict'

// Gathers the coverage reports that test runs left under `coverage/`: merges each level's parts
// into `coverage/<suite>/<level>/lcov.info` and prints one table of totals. It runs no tests.
// CI's Coverage job calls it after the test jobs, with each job's result; `pnpm coverage` uses
// the same functions after its own runs. See TESTING.md, "Coverage".
//
// Usage: node tooling/test-coverage/collect.cjs [--summary-file <path>] --job <name>=<result>...

const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const { lcovTotals, mergedReport, mergedTotals } = require('./lcov.cjs')
const { JOBS, MEASURED, measuredLevels, partDirectory } = require('./runs.cjs')

const ROOT = join(__dirname, '../..')
const COVERAGE = join(ROOT, 'coverage')

// What a GitHub job result means for the levels the job measures.
const OUTCOMES = {
  success: 'passed',
  failure: 'failed',
  cancelled: 'cancelled',
  skipped: 'skipped',
  '': 'skipped',
}

/** One run's report, or null when the run left none or one with no complete source record. */
function readPart(directory) {
  const report = join(directory, 'lcov.info')
  if (!existsSync(report)) {
    return null
  }
  const text = readFileSync(report, 'utf8')

  return lcovTotals(text).files === 0 ? null : text
}

/**
 * Merges a level's parts into `<coverage>/<suite>/<level>/lcov.info`. The report is written only
 * when every part left one, so a level that is partly measured uploads nothing; `missing` names
 * the parts that left none.
 */
function collectLevel(coverage, suite, level) {
  const texts = []
  const missing = []
  for (const { part } of MEASURED[suite][level].runs) {
    const text = readPart(partDirectory(coverage, suite, level, part))
    if (text === null) {
      missing.push(part)
    } else {
      texts.push(text)
    }
  }
  const report = join(coverage, suite, level, 'lcov.info')
  rmSync(report, { force: true })
  if (missing.length > 0) {
    return { text: null, totals: null, missing }
  }
  const text = mergedReport(texts)
  writeFileSync(report, text)

  return { text, totals: lcovTotals(text), missing }
}

/**
 * Every level of the chosen suites, collected: `outcomeOf(suite, level)` says how its tests went.
 * Returns each level's result and each suite's totals over its levels.
 */
function collect(coverage, suites, outcomeOf) {
  const results = []
  const suiteTotals = {}
  for (const suite of suites) {
    const texts = []
    for (const { level } of measuredLevels([suite])) {
      const { text, totals, missing } = collectLevel(coverage, suite, level)
      results.push({ suite, level, outcome: outcomeOf(suite, level), totals, missing })
      if (text !== null) {
        texts.push(text)
      }
    }
    if (texts.length > 0) {
      suiteTotals[suite] = mergedTotals(texts)
    }
  }

  return { results, suiteTotals }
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

/** A level by name, with the parts that left no report when only some did. */
function named({ suite, level, missing }) {
  const parts = MEASURED[suite][level].runs.length
  const some = missing.length > 0 && missing.length < parts

  return some ? `${suite} (${level}: ${missing.join(', ')})` : `${suite} (${level})`
}

/**
 * The Markdown table: a row for each level that ran, a row for each suite over its levels, and
 * the total over the suites. Failed, missing and skipped levels are named below it.
 */
function renderSummary(results, suiteTotals = {}) {
  const total = lcovTotals('')
  const row = (suite, level, tests, totals) =>
    `| ${suite} | ${level} | ${tests} | ${totals.files} | ${share(totals.lines)} | ${share(totals.functions)} | ${share(totals.branches)} |`
  const rows = []
  const ran = results.filter((result) => result.outcome !== 'skipped')
  for (const suite of new Set(ran.map((result) => result.suite))) {
    for (const { level, outcome, totals } of ran.filter((result) => result.suite === suite)) {
      rows.push(
        totals === null
          ? `| ${suite} | ${level} | ${outcome} | no report | – | – | – |`
          : row(suite, level, outcome, totals),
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
  const unfinished = ran.filter(({ outcome }) => outcome === 'failed' || outcome === 'cancelled')
  if (unfinished.length > 0) {
    lines.push(
      `Tests did not pass in ${unfinished.map(named).join(', ')}; those figures are incomplete.`,
      '',
    )
  }
  const missing = ran.filter((result) => result.totals === null)
  if (missing.length > 0) {
    lines.push(`No report from ${missing.map(named).join(', ')}.`, '')
  }
  const skipped = results.filter((result) => result.outcome === 'skipped')
  if (skipped.length > 0) {
    lines.push(`Not run here: ${skipped.map(named).join(', ')}.`, '')
  }

  return lines.join('\n')
}

/**
 * A level whose tests passed and that left no report always fails. A level whose tests did not
 * pass fails only where the caller ran the tests itself: in CI the test job reports that.
 */
function exitCode(results, { failOnTests }) {
  if (results.some((result) => result.outcome === 'passed' && result.totals === null)) {
    return 1
  }
  const ran = results.filter((result) => result.outcome !== 'skipped')
  if (failOnTests && ran.some((result) => result.outcome !== 'passed' || result.totals === null)) {
    return 1
  }

  return 0
}

const USAGE =
  'usage: node tooling/test-coverage/collect.cjs [--summary-file <path>] --job <name>=<result>...\n' +
  `jobs: ${Object.keys(JOBS).join(', ')}\n` +
  'results: success, failure, cancelled, skipped\n'

/** The summary file and each measuring job's outcome; every job must be given. */
function parseArguments(argv) {
  const outcomes = {}
  let summaryFile = null
  for (let index = 0; index < argv.length; index += 2) {
    const value = argv[index + 1]
    if (argv[index] === '--summary-file' && value) {
      summaryFile = value
    } else if (argv[index] === '--job' && value !== undefined) {
      const split = value.indexOf('=')
      const job = value.slice(0, split)
      const result = value.slice(split + 1)
      if (split <= 0 || !Object.hasOwn(JOBS, job) || !Object.hasOwn(OUTCOMES, result)) {
        throw new Error(`--job needs <name>=<result>, got ${value}`)
      }
      outcomes[job] = OUTCOMES[result]
    } else {
      throw new Error(`unknown argument ${argv[index]}`)
    }
  }
  const absent = Object.keys(JOBS).filter((job) => !Object.hasOwn(outcomes, job))
  if (absent.length > 0) {
    throw new Error(`no result given for ${absent.join(', ')}`)
  }

  return { outcomes, summaryFile }
}

function main(argv) {
  let options
  try {
    options = parseArguments(argv)
  } catch (error) {
    process.stderr.write(`coverage: ${error.message}\n${USAGE}`)
    return 2
  }
  const outcomeOf = (suite, level) => options.outcomes[MEASURED[suite][level].job]
  const { results, suiteTotals } = collect(COVERAGE, Object.keys(MEASURED), outcomeOf)
  const summary = renderSummary(results, suiteTotals)
  process.stdout.write(`${summary}\n`)
  if (options.summaryFile) {
    appendFileSync(options.summaryFile, `${summary}\n`)
  }

  return exitCode(results, { failOnTests: false })
}

module.exports = { collect, collectLevel, exitCode, parseArguments, renderSummary }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
