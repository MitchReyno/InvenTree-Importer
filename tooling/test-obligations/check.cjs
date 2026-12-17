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
const {
  MODES,
  comparisonCommit,
  existedAt,
  fileAt,
  removedRuns,
  textRuns,
} = require('./comparison.cjs')
const { coverageReport } = require('./coverage-report.cjs')
const { FLOW_KINDS, flowFindings } = require('./flows.cjs')
const { formatGapList, keyOf, parseGapList } = require('./gap-list.cjs')
const { PACKAGES, isInventoryFile, packageOf } = require('./inventory.cjs')
const { carriedFiles } = require('./moved.cjs')
const { KINDS: FILE_KINDS, NOUNS, packageObligations, testName } = require('./obligations.cjs')
const { REGISTER, UNKNOWN_LIST, parseRegister, readRegister } = require('./register.cjs')
const { codeView, writtenLines } = require('./written.cjs')

const ROOT = join(__dirname, '../..')
const GAP_LIST = 'tooling/test-obligations/gaps.txt'

// Every kind the gap list holds: what a file owes, and a flow's side with no test.
const SIDE_KINDS = Object.values(FLOW_KINDS)
const KINDS = [...FILE_KINDS, ...SIDE_KINDS]

// A change that writes this many lines in a file listed for an integration or a functional test
// adds the test.
const LISTED_FILE_LINES = 10
const GROWTH_KINDS = ['integration-test', 'functional-test']

/** The register's entries that name a file of no package, which no package's reading reports. */
function strayEntries(root, register) {
  const problems = []
  const isSource = (path) => {
    const owner = packageOf(path)
    const isContracts = owner !== null && owner.name === 'contracts'
    return isContracts && isInventoryFile(owner.name, owner.file) && existsSync(join(root, path))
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
      message: 'listed as a transport file, and is not a source file of contracts',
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

/** A file's lines of code, in order, without imports, re-exports of names and comments. */
function codeOf(text, fileName) {
  return codeView(text, fileName).filter((line) => line !== '')
}

/**
 * What a change removed from one listed file, as `carriedFiles` reads it: the runs of code the
 * file held at the comparison and holds no longer. The code is compared, so a line whose comment
 * alone changed is not removed.
 */
function removalOf(root, commit, file) {
  const old = codeOf(fileAt(root, commit, file) ?? '', file)
  if (!existsSync(join(root, file))) {
    return { runs: [old], whole: old }
  }
  const now = codeOf(readFileSync(join(root, file), 'utf8'), file)
  const asText = (lines) => lines.map((line) => `${line}\n`).join('')
  const { removed } = textRuns(asText(old), asText(now))
  return { runs: removed.map((run) => run.map(({ text }) => text)), whole: null }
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
    const changed = [...removedRuns(root, commit, listed).keys()]
    const removals = changed.map((file) => removalOf(root, commit, file))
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
  const baseRegister = comparison.readable
    ? parseRegister(fileAt(root, comparison.commit, REGISTER) ?? '{}')
    : null
  // A comparison register with a fault is not an empty one: nothing can be held against it.
  // A list this checker does not know says nothing about the comparison's flows.
  const baseFaults = (baseRegister?.errors ?? []).filter((error) => !error.endsWith(UNKNOWN_LIST))
  const isBaseSound = baseRegister !== null && baseFaults.length === 0
  if (baseRegister !== null && !isBaseSound) {
    problems.push({
      rule: 'comparison-register',
      file: REGISTER,
      message: `the comparison's register cannot be read, so its flows were not compared: ${baseFaults[0]}`,
    })
  }
  const flows = flowFindings(root, register, isBaseSound ? baseRegister : null)
  problems.push(...flows.problems)
  // The first flow sides are written against a comparison that held no flow.
  const isBeforeFlows = isBaseSound && baseRegister.flows.length === 0
  // A flow side keeps its gap only when the comparison held that side with no test.
  const baseSides = new Set(
    isBaseSound ? flowFindings(root, baseRegister, null).unmet.map(keyOf) : [],
  )
  const wasHeld = (entry) =>
    baseKeys.has(keyOf(entry)) &&
    (FILE_KINDS.includes(entry.kind) || !isBaseSound || baseSides.has(keyOf(entry)))
  for (const side of flows.unmet) {
    unmet.set(keyOf(side), side)
  }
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
    const isFirstOfKind = ({ kind }) =>
      !base.kinds.includes(kind) && (FILE_KINDS.includes(kind) || isBeforeFlows)
    const kept = entries.filter((entry) => wasHeld(entry) || isFirstOfKind(entry))
    const keptKeys = new Set(kept.map(keyOf))
    // A flow's side is never carried by moved code: it arrives with its test.
    const candidates = entries.filter(
      (entry) => !keptKeys.has(keyOf(entry)) && FILE_KINDS.includes(entry.kind),
    )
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
      .map((entry) => ({ ...entry, lines: written.get(entry.file) }))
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
 * How many lines of code a change wrote in each of the given files. The whole change is read, so
 * that a run moved in from another file is seen as a move.
 */
function writtenCode(root, commit, files) {
  const everywhere = Object.values(PACKAGES).map(({ directory }) => directory)
  const written = writtenLines(root, commit, everywhere)
  return new Map(files.map((file) => [file, written.get(file)?.lines.length ?? 0]))
}

/** What to do about an obligation that is neither met nor listed. */
function fixFor({ file, kind }) {
  if (SIDE_KINDS.includes(kind)) {
    return `Name the test that proves it in ${REGISTER}`
  }
  const beside = `Add ${testName(file, kind)} beside it`
  return kind === 'unit-test'
    ? `${beside}, importing it`
    : `${beside}, or a tested-by entry in ${REGISTER} naming the ${NOUNS[kind]} that reaches it`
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
        const rule = SIDE_KINDS.includes(entry.kind)
          ? 'a flow side is not added to the gap list. A new flow, or a new side of one, arrives with its test'
          : `a new ${entry.kind} entry is only for a new file made of code moved out of listed files. Add ${testName(entry.file, entry.kind)} beside it`
        report('new-entry', entry.file, rule)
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
      const fix = fixFor(obligation)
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
