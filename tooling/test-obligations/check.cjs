'use strict'

// `pnpm test:obligations`: which source files owe a unit, integration or functional test, whether
// each has it, and whether the gap list and the register are what the rules allow. See
// TESTING.md, "What a change ships".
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
const { PACKAGES, isInventoryFile, packageOf } = require('./inventory.cjs')
const { carriedFiles } = require('./moved.cjs')
const { KINDS, NOUNS, packageObligations, testName } = require('./obligations.cjs')
const { REGISTER, readRegister } = require('./register.cjs')
const { writtenLines } = require('./written.cjs')

const ROOT = join(__dirname, '../..')
const GAP_LIST = 'tooling/test-obligations/gaps.txt'

// A change that writes this many lines in a file listed for an integration or a functional test
// adds the test.
const LISTED_FILE_LINES = 10
const GROWTH_KINDS = ['integration-test', 'functional-test']

/** The register's entries that name a file of no package, which no package's reading reports. */
function strayEntries(root, register) {
  const problems = []
  const isSource = (path) => {
    const owner = packageOf(path)
    return owner !== null && isInventoryFile(owner.name, owner.file) && existsSync(join(root, path))
  }
  for (const [rule, list] of [
    ['entry-point', register.entryPoints],
    ['tested-by', register.testedBy],
  ]) {
    for (const { file } of list.filter((entry) => packageOf(entry.file) === null)) {
      problems.push({ rule, file, message: 'is not a file of a package the checker reads' })
    }
  }
  for (const file of register.transportFiles.filter((path) => !isSource(path))) {
    problems.push({
      rule: 'register-format',
      file,
      message: 'listed as a transport file, and is not a source file',
    })
  }
  return problems
}

/**
 * Every obligation of the tree that is not met, by gap-list key, with the register's entries that
 * do not hold and the obligations a `tested-by` entry was read for.
 */
function unmetObligations(root, register) {
  const unmet = new Map()
  const linked = new Set()
  const problems = strayEntries(root, register)
  let logicFiles = 0
  for (const [name, { directory }] of Object.entries(PACKAGES)) {
    const found = packageObligations(root, name, register)
    logicFiles += found.logicFiles
    problems.push(...found.problems)
    for (const obligation of found.owed) {
      const entry = { file: `${directory}/${obligation.file}`, kind: obligation.kind }
      if (obligation.linked) {
        linked.add(keyOf(entry))
      }
      if (!obligation.met) {
        unmet.set(keyOf(entry), { ...entry, why: obligation.why })
      }
    }
  }
  return { unmet, logicFiles, problems, linked }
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
  const register = readRegister(root)
  const { unmet, logicFiles, problems, linked } = unmetObligations(root, register)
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

  /**
   * The entries a change may not keep: each was on the comparison's list for an integration or a
   * functional test, and the change writes ten or more lines of code in its file.
   */
  function grownEntries(entries) {
    const held = entries.filter(
      (entry) => GROWTH_KINDS.includes(entry.kind) && baseKeys.has(keyOf(entry)),
    )
    if (base === null || held.length === 0) {
      return []
    }
    const written = writtenCode(root, comparison.commit, [...new Set(held.map(({ file }) => file))])
    return held
      .map((entry) => ({ ...entry, lines: written.get(entry.file) ?? 0 }))
      .filter(({ lines }) => lines >= LISTED_FILE_LINES)
  }

  return {
    root,
    register,
    problems,
    linked,
    unmet,
    logicFiles,
    list,
    hasList,
    comparison,
    allowedAmong,
    grownEntries,
  }
}

/**
 * How many lines of code a change wrote in each of the given files: added, not moved, and not an
 * import, a re-export of names, a comment or a blank line.
 */
function writtenCode(root, commit, files) {
  const counts = new Map()
  // The whole change is read, so that a run moved in from another file is seen as a move.
  const everywhere = Object.values(PACKAGES).map(({ directory }) => directory)
  for (const [file, { lines }] of writtenLines(root, commit, everywhere)) {
    if (!files.includes(file)) {
      continue
    }
    const code = writtenCodeLines(readFileSync(join(root, file), 'utf8'), file)
    counts.set(file, lines.filter((line) => code.has(line - 1)).length)
  }
  return counts
}

function check(options = {}) {
  const found = survey(options)
  const { unmet, logicFiles, list, hasList, comparison, allowedAmong } = found
  const violations = []
  const report = (rule, file, message) => violations.push({ rule, file, message })

  if (!comparison.readable) {
    report(
      'comparison-unreadable',
      comparison.ref,
      'the commit to compare with cannot be read, so new gap entries were not checked',
    )
  }
  for (const error of found.register.errors) {
    report('register-format', REGISTER, error)
  }
  for (const problem of found.problems) {
    report(problem.rule, problem.file, problem.message)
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
      if (found.linked.has(keyOf(entry))) {
        report(
          'gap-and-tested-by',
          entry.file,
          `on the gap list and in the register's tested-by list for ${entry.kind}. Keep one`,
        )
      }
      if (!allowed.has(keyOf(entry))) {
        report(
          'new-entry',
          entry.file,
          `a new ${entry.kind} entry is only for a new file made of code moved out of listed files. Add ${testName(entry.file, entry.kind)} beside it`,
        )
      }
    }
  }
  for (const entry of found.grownEntries(current)) {
    report(
      'listed-file-grew',
      entry.file,
      `this change writes ${entry.lines} lines in a file listed for ${entry.kind}. Add ${testName(entry.file, entry.kind)} beside it and remove the entry`,
    )
  }
  for (const [key, obligation] of unmet) {
    if (!listed.has(key)) {
      const fix =
        obligation.kind === 'unit-test'
          ? `Add ${testName(obligation.file, obligation.kind)} beside it, importing it`
          : `Add ${testName(obligation.file, obligation.kind)} beside it, or a tested-by entry in ${REGISTER} naming the ${NOUNS[obligation.kind]} that reaches it`
      report(`no-${obligation.kind}`, obligation.file, `${obligation.why}. ${fix}`)
    }
  }
  violations.sort((left, right) =>
    `${left.rule} ${left.file}` < `${right.rule} ${right.file}` ? -1 : 1,
  )
  const withoutUnitTest = [...unmet.values()].filter(({ kind }) => kind === 'unit-test').length
  return {
    violations,
    comparison,
    logicFiles,
    withoutUnitTest,
    unmet: unmet.size,
    listed: list.entries.length,
  }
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
  return `${plural(result.logicFiles, 'logic file')}, ${result.logicFiles - result.withoutUnitTest} with a unit test, ${plural(result.listed, 'gap entry', 'gap entries')}`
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
