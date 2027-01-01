#!/usr/bin/env node
'use strict'

// The written-lines rule: of the lines a pull request writes in source files, the share that the
// unit level of each file's package runs. CI's Coverage job runs it over the reports the test
// jobs published. See TESTING.md, "What a change ships".
//
// Usage: node tooling/test-obligations/written-lines.cjs --coverage <directory> [--report-only]
//          [--comparison first-parent|merge-base] [--measured <suite>=<true|false>]...
//          [--summary-file <path>]

const { appendFileSync, existsSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const { classOf } = require('./classify.cjs')
const { MODES, comparisonCommit } = require('./comparison.cjs')
const { PACKAGES, isInventoryFile, packageOf } = require('./inventory.cjs')
const { readRegister } = require('./register.cjs')
const { UNMEASURED_TRIGGERS, triggerReader } = require('./triggers.cjs')
const { writtenLines } = require('./written.cjs')

const ROOT = resolve(__dirname, '..', '..')

const MIN_WRITTEN_PERCENT = 80
// Below this many written lines the percentage is too coarse, so a count is allowed instead.
const SMALL_CHANGE_LINES = 10
const SMALL_CHANGE_UNCOVERED = 2

const SUITES = Object.keys(PACKAGES)

/** How often each line of each file ran, from an lcov report's `DA` records. */
function lineHits(text) {
  const files = new Map()
  let hits = null
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) {
      const file = line.slice('SF:'.length)
      hits = files.get(file) ?? new Map()
      files.set(file, hits)
    } else if (line.startsWith('DA:') && hits !== null) {
      const [number, count] = line.slice('DA:'.length).split(',')
      hits.set(Number(number), (hits.get(Number(number)) ?? 0) + Number(count))
    } else if (line === 'end_of_record') {
      hits = null
    }
  }
  return files
}

/**
 * Reads each suite's unit-level report. `measured` holds the collector's verdicts by suite. With
 * none, a suite is measured when its report exists: `pnpm coverage` leaves one after a failed run
 * too, so a local reading is only as good as that run.
 */
function unitReports(coverage, measured) {
  const reports = new Map()
  for (const suite of SUITES) {
    const path = join(coverage, suite, 'unit', 'lcov.info')
    const isMeasured = measured ? measured[suite] === true : existsSync(path)
    if (!isMeasured) {
      continue
    }
    if (!existsSync(path)) {
      throw new Error(`${suite}'s unit level is said to be measured, and ${path} is missing`)
    }
    reports.set(suite, lineHits(readFileSync(path, 'utf8')))
  }
  return reports
}

/**
 * The written files the rule counts: source files, without entry points, files that only forward
 * or hold fixed markup, and files with a SQL, route or workflow trigger, most of whose lines only a
 * database or an assembled app runs.
 */
function countedFiles(root, written) {
  const register = readRegister(root)
  const entryPoints = new Set(register.entryPoints.map(({ file }) => file))
  const readers = new Map()
  const counted = []
  for (const [path, { lines, isNew }] of written) {
    const owner = packageOf(path)
    if (owner === null || !isInventoryFile(owner.name, owner.file) || entryPoints.has(path)) {
      continue
    }
    if (!readers.has(owner.name)) {
      readers.set(owner.name, triggerReader(root, owner.name, register))
    }
    const text = readFileSync(join(root, path), 'utf8')
    const triggers = readers.get(owner.name).triggersOf(owner.file, text)
    const untested = ['forwarding', 'markup'].includes(classOf(text, path))
    if (!untested && !triggers.some((trigger) => UNMEASURED_TRIGGERS.includes(trigger))) {
      counted.push({ path, suite: owner.name, file: owner.file, lines, isNew })
    }
  }
  return counted
}

function passes(lines, covered) {
  if (lines < SMALL_CHANGE_LINES) {
    return lines - covered <= SMALL_CHANGE_UNCOVERED
  }
  return (covered / lines) * 100 >= MIN_WRITTEN_PERCENT
}

const percent = (covered, lines) => `${((covered / lines) * 100).toFixed(1)}%`

/** The rule a count of written lines is held to, in words. */
function ruleFor(lines) {
  return lines < SMALL_CHANGE_LINES
    ? `under ${SMALL_CHANGE_LINES} lines, at most ${SMALL_CHANGE_UNCOVERED} may be left`
    : `the rule is ${MIN_WRITTEN_PERCENT}%`
}

/** Line numbers as ranges: `3-5, 9`. */
function rangesOf(lines) {
  const ranges = []
  for (const line of lines) {
    const last = ranges.at(-1)
    if (last && last.end === line - 1) {
      last.end = line
    } else {
      ranges.push({ start: line, end: line })
    }
  }
  return ranges.map(({ start, end }) => (start === end ? `${start}` : `${start}-${end}`)).join(', ')
}

function violationsOf(files, lines, covered) {
  const violations = []
  if (!passes(lines, covered)) {
    const notRun = files
      .filter(({ uncovered }) => uncovered.length > 0)
      .map(({ file, uncovered }) => `${file} ${rangesOf(uncovered)}`)
    violations.push({
      rule: 'written-lines',
      file: '(pull request)',
      message: `unit tests run ${covered} of the ${lines} lines this change writes (${percent(covered, lines)}); ${ruleFor(lines)}. Not run: ${notRun.join('; ')}`,
    })
  }
  for (const file of files.filter((candidate) => candidate.isNew)) {
    if (!passes(file.lines, file.covered)) {
      violations.push({
        rule: 'written-lines-new-file',
        file: file.file,
        message: `unit tests run ${file.covered} of the ${file.lines} lines of this new file (${percent(file.covered, file.lines)}); ${ruleFor(file.lines)}. Not run: ${rangesOf(file.uncovered)}`,
      })
    }
  }
  return violations
}

/**
 * Applies the rule to the tree against its comparison commit.
 *
 * `files` are the counted files with a line the unit level has a record for: `lines` written,
 * `covered` of them run, and the `uncovered` line numbers. `lines` and `covered` are their sums.
 * `unmeasured` names the suites left out because their unit level was not measured, `unrecorded`
 * the counted files their suite's report does not hold, and `measured` the suites that were read.
 */
function writtenLinesResult({ root = ROOT, comparison: mode = 'merge-base', coverage, measured }) {
  const comparison = comparisonCommit(root, mode)
  const empty = { files: [], lines: 0, covered: 0, unmeasured: [], unrecorded: [], measured: [] }
  if (!comparison.readable) {
    const violation = {
      rule: 'comparison-unreadable',
      file: comparison.ref,
      message: 'the commit to compare with cannot be read, so the written lines were not checked',
    }
    return { ...empty, comparison, violations: [violation] }
  }
  const reports = unitReports(coverage, measured)
  const directories = Object.values(PACKAGES).map(({ directory }) => directory)
  const counted = countedFiles(root, writtenLines(root, comparison.commit, directories))
  const files = []
  const unmeasured = new Set()
  const unrecorded = []
  for (const { path, suite, file, lines, isNew } of counted) {
    if (lines.length === 0) {
      continue
    }
    if (!reports.has(suite)) {
      unmeasured.add(suite)
      continue
    }
    const hits = reports.get(suite).get(file)
    if (hits === undefined) {
      unrecorded.push(path)
      continue
    }
    const recorded = lines.filter((line) => hits.has(line))
    const uncovered = recorded.filter((line) => hits.get(line) === 0)
    if (recorded.length > 0) {
      const covered = recorded.length - uncovered.length
      files.push({ file: path, isNew, lines: recorded.length, covered, uncovered })
    }
  }
  const lines = files.reduce((sum, file) => sum + file.lines, 0)
  const covered = files.reduce((sum, file) => sum + file.covered, 0)
  return {
    comparison,
    files,
    lines,
    covered,
    unmeasured: [...unmeasured].sort(),
    unrecorded,
    measured: [...reports.keys()],
    violations: violationsOf(files, lines, covered),
  }
}

function headline(result) {
  if (result.violations.some(({ rule }) => rule === 'comparison-unreadable')) {
    return result.violations[0].message
  }
  if (result.measured.length === 0) {
    return 'no unit level was measured, so the rule was not applied'
  }
  if (result.lines === 0) {
    return 'this change writes no line that a measured unit level has a record for'
  }
  return `unit tests run ${result.covered} of the ${result.lines} lines this change writes (${percent(result.covered, result.lines)}); ${ruleFor(result.lines)} over the change, and each new file is held to the rule for its own lines`
}

/** What a run says besides its headline, one line each. */
function notes(result) {
  const lines = []
  if (result.unmeasured.length > 0) {
    lines.push(`Not measured, so left out: ${result.unmeasured.join(', ')}.`)
  }
  if (result.unrecorded.length > 0) {
    lines.push(`No record in the unit-level report, so left out: ${result.unrecorded.join(', ')}.`)
  }
  return lines
}

function renderSummary(result, reportOnly) {
  const capital = headline(result)
  const lines = ['### Written lines', '', `${capital[0].toUpperCase()}${capital.slice(1)}.`, '']
  for (const note of notes(result)) {
    lines.push(note, '')
  }
  const failing = result.violations.filter(({ rule }) => rule !== 'comparison-unreadable')
  if (failing.length > 0) {
    const status = reportOnly ? ' This is a report; nothing fails on it yet.' : ''
    lines.push(`${failing.length} under the rule.${status}`, '')
  }
  if (result.files.length > 0) {
    lines.push('| File | Written | Run | Not run |', '| --- | --- | --- | --- |')
    for (const file of result.files) {
      const name = `\`${file.file}\`${file.isNew ? ' (new)' : ''}`
      const notRun = rangesOf(file.uncovered) || '–'
      lines.push(`| ${name} | ${file.lines} | ${file.covered} | ${notRun} |`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

const USAGE =
  'usage: node tooling/test-obligations/written-lines.cjs --coverage <directory> [--report-only]\n' +
  '         [--comparison first-parent|merge-base] [--measured <suite>=<true|false>]...\n' +
  '         [--summary-file <path>]\n'

/** One `--measured` value: a suite and the collector's verdict. An empty verdict is false. */
function measuredVerdict(value) {
  const split = value.indexOf('=')
  const suite = value.slice(0, split)
  const verdict = value.slice(split + 1)
  if (split === -1 || !SUITES.includes(suite) || !['true', 'false', ''].includes(verdict)) {
    throw new Error(`--measured is <suite>=<true|false>, for ${SUITES.join(', ')}`)
  }
  return [suite, verdict === 'true']
}

function parseArguments(argv) {
  const options = { reportOnly: false, comparison: 'merge-base' }
  const values = {
    '--root': 'root',
    '--summary-file': 'summaryFile',
    '--coverage': 'coverage',
    '--comparison': 'comparison',
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--report-only') {
      options.reportOnly = true
      continue
    }
    const value = argv[index + 1]
    index += 1
    if (argument !== '--measured' && !Object.hasOwn(values, argument)) {
      throw new Error(`unknown argument ${argument}`)
    }
    if (!value || value.startsWith('--')) {
      throw new Error(`${argument} needs a value`)
    }
    if (argument === '--measured') {
      const [suite, verdict] = measuredVerdict(value)
      options.measured = { ...options.measured, [suite]: verdict }
    } else {
      options[values[argument]] = value
    }
  }
  if (!Object.hasOwn(MODES, options.comparison)) {
    throw new Error(`--comparison is ${Object.keys(MODES).join(' or ')}`)
  }
  if (!options.coverage) {
    throw new Error('--coverage needs a directory')
  }
  return options
}

function run(options) {
  const result = writtenLinesResult(options)
  process.stdout.write(`written lines: ${headline(result)}\n`)
  for (const note of notes(result)) {
    process.stdout.write(`${note}\n`)
  }
  for (const { rule, file, message } of result.violations) {
    process.stdout.write(`${rule}  ${file}  ${message}\n`)
  }
  if (options.summaryFile) {
    appendFileSync(options.summaryFile, `${renderSummary(result, options.reportOnly)}\n`)
  }
  return result.violations.length > 0 && !options.reportOnly ? 1 : 0
}

function main(argv) {
  let options
  try {
    options = parseArguments(argv)
  } catch (error) {
    process.stderr.write(`written lines: ${error.message}\n${USAGE}`)
    return 2
  }
  try {
    return run(options)
  } catch (error) {
    // A report said to be measured that is missing, for one. A report-only run still passes.
    const message = `written lines: could not finish: ${error.message}`
    process.stdout.write(`${message}\n`)
    if (options.summaryFile) {
      appendFileSync(options.summaryFile, `### Written lines\n\n${message}\n\n`)
    }
    return options.reportOnly ? 0 : 1
  }
}

module.exports = { renderSummary, writtenLinesResult }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
