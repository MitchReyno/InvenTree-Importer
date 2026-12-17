'use strict'

// `pnpm test:obligations`: which source files owe a unit test, whether each has one, and whether
// the gap list is what the rules allow. See TESTING.md, "What a change ships".
//
// Usage: node tooling/test-obligations/check.cjs [--update] [--report-only]
//          [--comparison first-parent|merge-base] [--summary-file <path>] [--coverage <directory>]

const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

const ts = require('typescript')

const { parse } = require('./classify.cjs')
const { MODES, comparisonCommit, existedAt, fileAt, removedRuns } = require('./comparison.cjs')
const { coverageReport } = require('./coverage-report.cjs')
const { formatGapList, keyOf, parseGapList } = require('./gap-list.cjs')
const { PACKAGES } = require('./inventory.cjs')
const { movedLines } = require('./moved.cjs')
const { stemOf, unitObligations } = require('./obligations.cjs')

const ROOT = join(__dirname, '../..')
const GAP_LIST = 'tooling/test-obligations/gaps.txt'

// The kinds of test a gap entry can owe. A list that names another fails the check.
const KINDS = ['unit-test']

/** Every obligation of the tree that is not met, by gap-list key. */
function unmetObligations(root) {
  const unmet = new Map()
  let logicFiles = 0
  for (const [name, { directory }] of Object.entries(PACKAGES)) {
    for (const obligation of unitObligations(root, name)) {
      logicFiles += 1
      if (!obligation.met) {
        const entry = { file: `${directory}/${obligation.file}`, kind: 'unit-test' }
        unmet.set(keyOf(entry), { ...entry, why: obligation.why })
      }
    }
  }
  return { unmet, logicFiles }
}

function readList(text) {
  return text === null ? { kinds: [], entries: [], errors: [] } : parseGapList(text)
}

/** The 0-based lines of a file that hold code other than imports and re-exports of names. */
function writtenCodeLines(text, fileName) {
  const source = parse(text, fileName)
  const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line
  const exempt = new Set()
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
      for (
        let line = lineOf(statement.getStart(source));
        line <= lineOf(statement.end);
        line += 1
      ) {
        exempt.add(line)
      }
    }
  }
  const languageVariant = fileName.endsWith('.tsx') ? ts.LanguageVariant.JSX : undefined
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, languageVariant, text)
  const code = new Set()
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    const first = lineOf(scanner.getTokenStart())
    const last = lineOf(scanner.getTokenEnd())
    for (let line = first; line <= last; line += 1) {
      if (!exempt.has(line)) {
        code.add(line)
      }
    }
  }
  return code
}

/**
 * The rule for a new gap entry: its file is new, and every line of code in it moved out of files
 * the comparison's list held for the same kind.
 */
function newEntryAllowed(root, commit, base, entry) {
  if (existedAt(root, commit, entry.file)) {
    return false
  }
  const text = readFileSync(join(root, entry.file), 'utf8')
  const listed = base.entries.filter(({ kind }) => kind === entry.kind).map(({ file }) => file)
  const moved = movedLines(text.split('\n'), removedRuns(root, commit, listed))
  return [...writtenCodeLines(text, entry.file)].every((line) => moved[line])
}

/** Reads the tree, its list and the comparison, and says which entries the rules allow. */
function survey({ root = ROOT, comparison: mode = 'merge-base' }) {
  const { unmet, logicFiles } = unmetObligations(root)
  const listPath = join(root, GAP_LIST)
  const list = readList(existsSync(listPath) ? readFileSync(listPath, 'utf8') : null)
  const comparison = comparisonCommit(root, mode)
  const base = comparison.readable ? readList(fileAt(root, comparison.commit, GAP_LIST)) : null
  const baseKeys = new Set((base?.entries ?? []).map(keyOf))

  /** Whether the rules let this unmet obligation be on the list. */
  function allowed(entry, isListed) {
    if (base === null) {
      // Nothing to compare with, so the list can keep what it has and gain nothing.
      return isListed
    }
    return (
      baseKeys.has(keyOf(entry)) ||
      !base.kinds.includes(entry.kind) ||
      newEntryAllowed(root, comparison.commit, base, entry)
    )
  }

  return { root, unmet, logicFiles, list, comparison, allowed }
}

function unitTestName(file) {
  return `${stemOf(file)}.test.${file.endsWith('.tsx') ? 'tsx' : 'ts'}`
}

function check(options = {}) {
  const { unmet, logicFiles, list, comparison, allowed } = survey(options)
  const violations = []
  const report = (rule, file, message) => violations.push({ rule, file, message })

  if (!comparison.readable) {
    report(
      'comparison-unreadable',
      comparison.ref,
      'the commit to compare with cannot be read, so new gap entries were not checked',
    )
  }
  for (const error of list.errors) {
    report('gap-list-format', GAP_LIST, error)
  }
  for (const kind of list.kinds.filter((named) => !KINDS.includes(named))) {
    report('unknown-kind', GAP_LIST, `the header names ${kind}, which the checker does not know`)
  }
  const listed = new Set()
  for (const entry of list.entries) {
    if (!KINDS.includes(entry.kind)) {
      report('unknown-kind', entry.file, `${entry.kind} is not a kind the checker knows`)
    } else if (!unmet.has(keyOf(entry))) {
      report(
        'stale-entry',
        entry.file,
        `listed for ${entry.kind}, which it no longer owes. Run pnpm test:obligations --update`,
      )
    } else {
      listed.add(keyOf(entry))
      if (!allowed(entry, true)) {
        report(
          'new-entry',
          entry.file,
          `a new ${entry.kind} entry is only for a new file made of code moved out of listed files. Add ${unitTestName(entry.file)} beside it`,
        )
      }
    }
  }
  for (const [key, obligation] of unmet) {
    if (!listed.has(key)) {
      report(
        'no-unit-test',
        obligation.file,
        `${obligation.why}. Add ${unitTestName(obligation.file)} beside it, importing it`,
      )
    }
  }
  violations.sort((left, right) =>
    `${left.rule} ${left.file}` < `${right.rule} ${right.file}` ? -1 : 1,
  )
  return { violations, comparison, logicFiles, unmet: unmet.size, listed: list.entries.length }
}

/** Rewrites the list: drops stale entries, and adds the entries the rules allow. */
function update(options = {}) {
  const { root, unmet, list, allowed } = survey(options)
  const before = new Set(list.entries.map(keyOf))
  const entries = [...unmet.values()]
    .filter((entry) => allowed(entry, before.has(keyOf(entry))))
    .map(({ file, kind }) => ({ file, kind }))
  const after = new Set(entries.map(keyOf))
  mkdirSync(dirname(join(root, GAP_LIST)), { recursive: true })
  writeFileSync(join(root, GAP_LIST), formatGapList(KINDS, entries))
  return {
    added: [...after].filter((key) => !before.has(key)).length,
    removed: [...before].filter((key) => !after.has(key)).length,
  }
}

const USAGE =
  'usage: pnpm test:obligations [--update] [--report-only] [--comparison first-parent|merge-base]\n' +
  '         [--summary-file <path>] [--coverage <directory>]\n'

function parseArguments(argv) {
  const options = { update: false, reportOnly: false, comparison: 'merge-base' }
  const values = {
    '--root': 'root',
    '--summary-file': 'summaryFile',
    '--coverage': 'coverage',
    '--comparison': 'comparison',
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--update') {
      options.update = true
    } else if (argument === '--report-only') {
      options.reportOnly = true
    } else if (Object.hasOwn(values, argument)) {
      const value = argv[index + 1]
      index += 1
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} needs a value`)
      }
      options[values[argument]] = value
    } else {
      throw new Error(`unknown argument ${argument}`)
    }
  }
  if (!Object.hasOwn(MODES, options.comparison)) {
    throw new Error(`--comparison is ${Object.keys(MODES).join(' or ')}`)
  }
  return options
}

const plural = (count, noun, many = `${noun}s`) => `${count} ${count === 1 ? noun : many}`

function countsLine(result) {
  return `${plural(result.logicFiles, 'logic file')}, ${result.logicFiles - result.unmet} with a unit test, ${plural(result.listed, 'gap entry', 'gap entries')}`
}

function renderSummary(result) {
  const lines = ['### Test obligations', '', `${countsLine(result)}.`, '']
  if (result.violations.length === 0) {
    lines.push('No violations.', '')
    return lines.join('\n')
  }
  lines.push('| Rule | File | What to do |', '| --- | --- | --- |')
  for (const { rule, file, message } of result.violations) {
    lines.push(`| \`${rule}\` | \`${file}\` | ${message.replaceAll('|', '\\|')} |`)
  }
  lines.push('')
  return lines.join('\n')
}

function main(argv) {
  let options
  try {
    options = parseArguments(argv)
  } catch (error) {
    process.stderr.write(`test obligations: ${error.message}\n${USAGE}`)
    return 2
  }
  const scope = { root: options.root ?? ROOT, comparison: options.comparison }
  if (options.update) {
    const { added, removed } = update(scope)
    process.stdout.write(
      `${GAP_LIST}: added ${plural(added, 'entry', 'entries')}, removed ${plural(removed, 'entry', 'entries')}\n`,
    )
  }
  const result = check(scope)
  process.stdout.write(`test obligations: ${countsLine(result)}\n`)
  for (const { rule, file, message } of result.violations) {
    process.stdout.write(`${rule}  ${file}  ${message}\n`)
  }
  if (result.violations.length > 0) {
    process.stdout.write(`${plural(result.violations.length, 'violation')}\n`)
  }
  if (options.summaryFile) {
    appendFileSync(options.summaryFile, `${renderSummary(result)}\n`)
  }
  if (options.coverage) {
    process.stdout.write(`\n${coverageReport(options.coverage).join('\n')}\n`)
  }
  return result.violations.length > 0 && !options.reportOnly ? 1 : 0
}

module.exports = { GAP_LIST, KINDS, check, update }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
