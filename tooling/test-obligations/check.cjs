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
const { carriedFiles } = require('./moved.cjs')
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
  // Lines as Git counts them: the parser also breaks a line at U+2028 and U+2029.
  const starts = [0]
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    starts.push(index + 1)
  }
  const lineOf = (position) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (starts[middle] <= position) {
        low = middle
      } else {
        high = middle - 1
      }
    }
    return low
  }
  const code = new Set()

  // Tokens come from the parsed tree, so text inside a regular expression or a template is never
  // read as a comment.
  function visit(node) {
    if (ts.isJSDoc(node)) {
      return
    }
    if (node.getChildCount(source) > 0) {
      node.getChildren(source).forEach(visit)
      return
    }
    if (node.getText(source).trim() === '') {
      return
    }
    for (let line = lineOf(node.getStart(source)); line <= lineOf(node.getEnd()); line += 1) {
      code.add(line)
    }
  }

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
      visit(statement)
    }
  }
  return code
}

/** A file's lines of code, in order, without imports, re-exports of names and comments. */
function codeOf(text, fileName) {
  const lines = text.split('\n')
  return [...writtenCodeLines(text, fileName)]
    .sort((left, right) => left - right)
    .map((line) => lines[line])
}

/**
 * What a change removed from one listed file, as `carriedFiles` reads it. The file's text at the
 * comparison says which removed lines were code, so a line inside a comment never counts.
 */
function removalOf(root, commit, file, runs) {
  const old = fileAt(root, commit, file) ?? ''
  if (!existsSync(join(root, file))) {
    const whole = codeOf(old, file)
    return { runs: [whole], whole }
  }
  const code = writtenCodeLines(old, file)
  return {
    runs: runs.map((run) => run.filter(({ line }) => code.has(line)).map(({ text }) => text)),
    whole: null,
  }
}

/**
 * The new gap entries the move rule allows, by key: each one's file is new, and every line of
 * code in it moved out of files the comparison's list held for the same kind. The candidates of a
 * kind share one change's removed lines, in the list's order, so one removal carries one of them.
 */
function movedEntries(root, commit, base, candidates) {
  const allowed = new Set()
  const ordered = [...candidates]
    .filter((entry) => !existedAt(root, commit, entry.file))
    .sort((left, right) => (keyOf(left) < keyOf(right) ? -1 : 1))
  for (const kind of new Set(ordered.map((entry) => entry.kind))) {
    const listed = base.entries.filter((entry) => entry.kind === kind).map(({ file }) => file)
    const removals = [...removedRuns(root, commit, listed)].map(([file, runs]) =>
      removalOf(root, commit, file, runs),
    )
    const files = ordered
      .filter((entry) => entry.kind === kind)
      .map((entry) => ({
        key: keyOf(entry),
        code: codeOf(readFileSync(join(root, entry.file), 'utf8'), entry.file),
      }))
    for (const key of carriedFiles(files, removals)) {
      allowed.add(key)
    }
  }
  return allowed
}

/** Reads the tree, its list and the comparison, and says which entries the rules allow. */
function survey({ root = ROOT, comparison: mode = 'merge-base' }) {
  const { unmet, logicFiles } = unmetObligations(root)
  const listPath = join(root, GAP_LIST)
  const hasList = existsSync(listPath)
  const list = readList(hasList ? readFileSync(listPath, 'utf8') : null)
  const comparison = comparisonCommit(root, mode)
  const base = comparison.readable ? readList(fileAt(root, comparison.commit, GAP_LIST)) : null
  const baseKeys = new Set((base?.entries ?? []).map(keyOf))

  /**
   * Which of these unmet obligations the rules let be on the list. `isListed` says whether each
   * is on it now.
   */
  function allowedAmong(entries, isListed) {
    if (base === null) {
      // Nothing to compare with, so the list can keep what it has and gain nothing.
      return new Set(entries.filter(isListed).map(keyOf))
    }
    const kept = entries.filter(
      (entry) => baseKeys.has(keyOf(entry)) || !base.kinds.includes(entry.kind),
    )
    const keptKeys = new Set(kept.map(keyOf))
    const candidates = entries.filter((entry) => !keptKeys.has(keyOf(entry)))
    return new Set([...keptKeys, ...movedEntries(root, comparison.commit, base, candidates)])
  }

  return { root, unmet, logicFiles, list, hasList, comparison, allowedAmong }
}

function unitTestName(file) {
  return `${stemOf(file)}.test.${file.endsWith('.tsx') ? 'tsx' : 'ts'}`
}

function check(options = {}) {
  const { unmet, logicFiles, list, hasList, comparison, allowedAmong } = survey(options)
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
  // A header without a kind would make the next change's list the first of that kind.
  for (const kind of hasList ? KINDS.filter((known) => !list.kinds.includes(known)) : []) {
    report('gap-list-format', GAP_LIST, `the header does not name ${kind}`)
  }
  const current = list.entries.filter(
    (entry) => KINDS.includes(entry.kind) && unmet.has(keyOf(entry)),
  )
  const allowed = allowedAmong(current, () => true)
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
      if (!allowed.has(keyOf(entry))) {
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
  const { root, unmet, list, allowedAmong } = survey(options)
  const before = new Set(list.entries.map(keyOf))
  const allowed = allowedAmong([...unmet.values()], (entry) => before.has(keyOf(entry)))
  const entries = [...unmet.values()]
    .filter((entry) => allowed.has(keyOf(entry)))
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
  try {
    return run(options)
  } catch (error) {
    // A source file that does not parse, for one. A report-only run still passes.
    const message = `test obligations: could not finish: ${error.message}`
    process.stdout.write(`${message}\n`)
    if (options.summaryFile) {
      appendFileSync(options.summaryFile, `### Test obligations\n\n${message}\n\n`)
    }
    return options.reportOnly ? 0 : 1
  }
}

function run(options) {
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
