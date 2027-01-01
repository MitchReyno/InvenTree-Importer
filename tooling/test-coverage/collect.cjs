'use strict'

// Gathers the coverage reports that test runs left under `coverage/`: merges each level's parts
// into `coverage/<suite>/<level>/lcov.info` and prints one table of totals. It runs no tests.
// CI's Coverage job calls it after the test jobs, with each job's result; `pnpm coverage` uses
// the same functions after its own runs. See TESTING.md, "Coverage".
//
// Usage: node tooling/test-coverage/collect.cjs [--summary-file <path>] [--github-output <path>]
//   [--download <outcome>] [--kinds <list>] [--unknown-kinds <list>]
//   --selected <group>=<true|false>... --job <name>=<result>...

const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const { KINDS, VARIABLE, readKindList } = require('./kinds.cjs')
const { endsMidRecord, lcovTotals, mergedReport, mergedTotals } = require('./lcov.cjs')
const { GROUPS, JOBS, MEASURED, flagOf, measuredLevels, partDirectory } = require('./runs.cjs')

const ROOT = join(__dirname, '../..')
const COVERAGE = join(ROOT, 'coverage')

// What a GitHub job result means for the levels the job measures. A job the changed paths
// selected always runs, so no result for one is `unknown`, never taken for a skip.
const OUTCOMES = {
  success: 'passed',
  failure: 'failed',
  cancelled: 'cancelled',
  skipped: 'skipped',
  '': 'skipped',
}

function outcomeOfJob(result, selected) {
  const outcome = OUTCOMES[result]

  return outcome === 'skipped' && selected ? 'unknown' : outcome
}

/**
 * One run's report, or null when the run left none, one with no source record, or one that ends
 * inside a record: a report cut short is not a measurement.
 */
function readPart(directory) {
  const report = join(directory, 'lcov.info')
  if (!existsSync(report)) {
    return null
  }
  const text = readFileSync(report, 'utf8')

  return lcovTotals(text).files === 0 || endsMidRecord(text) ? null : text
}

/**
 * Merges a level's parts into `<coverage>/<suite>/<level>/lcov.info`. The report is written only
 * when every part left one and the parts were all downloaded, so nothing reads a level that is
 * partly measured; `missing` names the parts that left none.
 */
function collectLevel(coverage, suite, level, { downloaded = true } = {}) {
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
  if (missing.length > 0 || !downloaded) {
    return { text: null, totals: null, missing, found: texts.length }
  }
  const text = mergedReport(texts)
  writeFileSync(report, text)

  return { text, totals: lcovTotals(text), missing, found: texts.length }
}

/**
 * Every level of the chosen suites, collected: `outcomeOf(suite, level)` says how its tests went.
 * Returns each level's result and each suite's totals over its levels.
 */
function collect(coverage, suites, outcomeOf, options = {}) {
  const results = []
  const suiteTotals = {}
  for (const suite of suites) {
    const texts = []
    for (const { level } of measuredLevels([suite], options)) {
      const { text, totals, missing, found } = collectLevel(coverage, suite, level, options)
      results.push({ suite, level, outcome: outcomeOf(suite, level), totals, missing, found })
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

/** A level is measured when its tests passed and it has its report. Only those are uploaded. */
function measured({ outcome, totals }) {
  return outcome === 'passed' && totals !== null
}

/** A level that did not run here, or whose kind is switched off: it has no row in the table. */
function notMeasuredHere({ outcome }) {
  return outcome === 'skipped' || outcome === 'off'
}

/** A level that should have left nothing, and which has a report all the same. */
function unexplained(result) {
  return notMeasuredHere(result) && result.found > 0
}

// Why a level whose job did not pass has no measurement.
const UNMEASURED_BECAUSE = {
  failed: 'its job failed',
  cancelled: 'its job was cancelled',
  skipped: 'the changed paths did not select it',
  unknown: 'its job has no result',
  off: 'its measurement is switched off',
}

/** Why a level has no measurement. One whose job passed is missing a report, or all of them. */
function unmeasuredBecause({ suite, level, outcome, missing }, downloaded) {
  if (outcome !== 'passed') {
    return UNMEASURED_BECAUSE[outcome]
  }
  if (!downloaded) {
    return 'the reports were not all downloaded'
  }
  const parts = MEASURED[suite][level].runs.length

  return missing.length < parts ? `no report from ${missing.join(', ')}` : 'it left no report'
}

/** The line that opens the summary when the written-lines rule has a unit level it cannot read. */
function unmeasuredNote(results, downloaded) {
  const unread = results.filter((result) => result.level === 'unit' && !measured(result))
  if (unread.length === 0) {
    return []
  }
  const named = unread.map((result) => `${result.suite} (${unmeasuredBecause(result, downloaded)})`)

  return [
    `Unit level not measured, so the written-lines rule leaves it out: ${named.join(', ')}.`,
    '',
  ]
}

/** The lines that say which kinds are switched on, when the caller was told. */
function kindsNote(kinds, unknownKinds) {
  if (kinds === null) {
    return []
  }
  const lines = [`Measured kinds: ${kinds.length > 0 ? kinds.join(', ') : 'none'} (${VARIABLE}).`]
  if (unknownKinds.length > 0) {
    lines.push(
      '',
      `${VARIABLE} names no such kind: ${unknownKinds.join(', ')}. The kinds are ${KINDS.join(', ')}.`,
    )
  }

  return [...lines, '']
}

/**
 * The Markdown table: a row for each level that ran, a row for each suite over its levels, and
 * the total over the suites. The kinds switched on and the unmeasured unit levels are named above
 * it, and failed, missing, unknown, skipped and switched-off levels below it.
 */
function renderSummary(
  results,
  suiteTotals = {},
  { downloaded = true, kinds = null, unknownKinds = [] } = {},
) {
  const total = lcovTotals('')
  const row = (suite, level, tests, totals) =>
    `| ${suite} | ${level} | ${tests} | ${totals.files} | ${share(totals.lines)} | ${share(totals.functions)} | ${share(totals.branches)} |`
  const rows = []
  const ran = results.filter((result) => !notMeasuredHere(result))
  // After a failed download a level whose parts all arrived is withheld, not missing.
  const isWithheld = ({ totals, missing }) => totals === null && !downloaded && missing.length === 0
  for (const suite of new Set(ran.map((result) => result.suite))) {
    for (const result of ran.filter((candidate) => candidate.suite === suite)) {
      const { level, outcome, totals } = result
      const unread = isWithheld(result) ? 'not read' : 'no report'
      rows.push(
        totals === null
          ? `| ${suite} | ${level} | ${outcome} | ${unread} | – | – | – |`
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
    ...kindsNote(kinds, unknownKinds),
    ...unmeasuredNote(results, downloaded),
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
  const missing = ran.filter((result) => result.totals === null && !isWithheld(result))
  if (missing.length > 0) {
    lines.push(`No report from ${missing.map(named).join(', ')}.`, '')
  }
  const unknown = ran.filter((result) => result.outcome === 'unknown')
  if (unknown.length > 0) {
    lines.push(
      `No result for ${unknown.map(named).join(', ')}, whose job the changed paths selected.`,
      '',
    )
  }
  const strays = results.filter((result) => unexplained(result) && result.outcome === 'skipped')
  if (strays.length > 0) {
    lines.push(
      `Reports found for ${strays.map(named).join(', ')}, whose job is reported as not run.`,
      '',
    )
  }
  const measuredOff = results.filter((result) => unexplained(result) && result.outcome === 'off')
  if (measuredOff.length > 0) {
    lines.push(
      `Reports found for ${measuredOff.map(named).join(', ')}, whose measurement is switched off.`,
      '',
    )
  }
  const skipped = results.filter((result) => result.outcome === 'skipped')
  if (skipped.length > 0) {
    lines.push(`Not run here: ${skipped.map(named).join(', ')}.`, '')
  }
  const off = results.filter((result) => result.outcome === 'off')
  if (off.length > 0) {
    lines.push(`Switched off: ${off.map(named).join(', ')}.`, '')
  }

  return lines.join('\n')
}

/**
 * What the reports and the results disagree on always fails: a level whose tests passed and that
 * left no report, a selected job with no result, and a report from a job said not to have run or
 * from a kind that is switched off. So does a download that failed, since no report is then known
 * to be whole, and so does a switch that names no such kind. A level whose tests did not pass
 * fails only where the caller ran the tests itself: in CI the test job reports that.
 */
function exitCode(results, { failOnTests, downloaded = true, unknownKinds = [] }) {
  const lost = ({ outcome, totals }) => outcome === 'passed' && totals === null
  if (
    !downloaded ||
    unknownKinds.length > 0 ||
    results.some((result) => lost(result) || result.outcome === 'unknown' || unexplained(result))
  ) {
    return 1
  }
  const ran = results.filter((result) => !notMeasuredHere(result))
  if (failOnTests && ran.some((result) => result.outcome !== 'passed' || result.totals === null)) {
    return 1
  }

  return 0
}

const USAGE =
  'usage: node tooling/test-coverage/collect.cjs [--summary-file <path>] [--github-output <path>]\n' +
  '  [--download <outcome>] [--kinds <list>] [--unknown-kinds <list>]\n' +
  '  --selected <group>=<true|false>... --job <name>=<result>...\n' +
  `groups: ${GROUPS.join(', ')}\n` +
  `jobs: ${Object.keys(JOBS).join(', ')}\n` +
  'results: success, failure, cancelled, skipped\n' +
  `kinds: a JSON list of ${KINDS.join(', ')}; every kind when --kinds is not given\n`

/** `<name>=<value>` split at its first `=`, or null when it has no name. */
function pair(value) {
  const split = value.indexOf('=')

  return split <= 0 ? null : [value.slice(0, split), value.slice(split + 1)]
}

/**
 * The output files, each measuring job's outcome and the kinds switched on. Every group's
 * selection and every job's result must be given, so a result the workflow failed to hand on is
 * not taken for a skip.
 */
function parseArguments(argv) {
  const results = {}
  const selected = {}
  const files = { '--summary-file': null, '--github-output': null }
  let download = 'success'
  let kinds = null
  let unknownKinds = []
  for (let index = 0; index < argv.length; index += 2) {
    const option = argv[index]
    const value = argv[index + 1]
    if (Object.hasOwn(files, option) && value) {
      files[option] = value
    } else if (
      option === '--download' &&
      ['success', 'failure', 'cancelled', 'skipped'].includes(value)
    ) {
      download = value
    } else if (option === '--kinds' && value !== undefined) {
      kinds = readKindList(value, option)
      const strangers = kinds.filter((kind) => !KINDS.includes(kind))
      if (strangers.length > 0) {
        throw new Error(`--kinds names no such kind: ${strangers.join(', ')}`)
      }
    } else if (option === '--unknown-kinds' && value !== undefined) {
      unknownKinds = readKindList(value, option)
    } else if (option === '--job' && value !== undefined) {
      const [job, result] = pair(value) ?? []
      if (!Object.hasOwn(JOBS, job ?? '') || !Object.hasOwn(OUTCOMES, result)) {
        throw new Error(`--job needs <name>=<result>, got ${value}`)
      }
      results[job] = result
    } else if (option === '--selected' && value !== undefined) {
      const [group, chosen] = pair(value) ?? []
      if (!GROUPS.includes(group) || !['true', 'false'].includes(chosen)) {
        throw new Error(`--selected needs <group>=<true|false>, got ${value}`)
      }
      selected[group] = chosen === 'true'
    } else {
      throw new Error(`unknown argument ${option}`)
    }
  }
  const absent = [
    ...Object.keys(JOBS).filter((job) => !Object.hasOwn(results, job)),
    ...GROUPS.filter((group) => !Object.hasOwn(selected, group)),
  ]
  if (absent.length > 0) {
    throw new Error(`nothing given for ${absent.join(', ')}`)
  }
  const outcomes = {}
  for (const [job, result] of Object.entries(results)) {
    outcomes[job] = outcomeOfJob(result, selected[JOBS[job].group])
  }

  return {
    outcomes,
    summaryFile: files['--summary-file'],
    githubOutput: files['--github-output'],
    downloaded: download === 'success',
    kinds,
    unknownKinds,
  }
}

/**
 * One `<flag>=true|false` line for each level, for the workflow's upload steps to read. When the
 * reports were not all downloaded, no level is known to be whole, so none is uploaded.
 */
function uploadOutputs(results, { downloaded = true } = {}) {
  return results
    .map((result) => `${flagOf(result.suite, result.level)}=${downloaded && measured(result)}\n`)
    .join('')
}

/** How one level went: its job's outcome, or `off` when its kind is switched off. */
function levelOutcome({ outcomes, kinds }, suite, level) {
  const isOn = kinds === null || kinds.includes(level)

  return isOn ? outcomes[MEASURED[suite][level].job] : 'off'
}

const NOT_DOWNLOADED =
  'The test jobs’ reports were not all downloaded, so no level is uploaded and this job fails.\n'

function main(argv) {
  let options
  try {
    options = parseArguments(argv)
  } catch (error) {
    process.stderr.write(`coverage: ${error.message}\n${USAGE}`)
    return 2
  }
  const outcomeOf = (suite, level) => levelOutcome(options, suite, level)
  const { results, suiteTotals } = collect(COVERAGE, Object.keys(MEASURED), outcomeOf, options)
  const table = renderSummary(results, suiteTotals, options)
  const summary = options.downloaded ? table : `${table}\n${NOT_DOWNLOADED}`
  process.stdout.write(`${summary}\n`)
  if (options.summaryFile) {
    appendFileSync(options.summaryFile, `${summary}\n`)
  }
  if (options.githubOutput) {
    appendFileSync(options.githubOutput, uploadOutputs(results, options))
  }

  return exitCode(results, { ...options, failOnTests: false })
}

module.exports = {
  collect,
  collectLevel,
  exitCode,
  levelOutcome,
  parseArguments,
  renderSummary,
  uploadOutputs,
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
