'use strict'

// Compares two case lists as multisets of (file, name path, outcome), to show that a package's
// tests are the same cases with the same outcomes under another runner.
//
// Usage:
//   node tooling/test-placement/case-list.cjs compare <before.jsonl> <after.jsonl>
//     [--mapping <mapping.json>] [--paths <paths.json>]
//
// A list is the JSON lines inventory-reporter.mjs and vitest-inventory-reporter.mjs write:
//   { "file", "names": [suite..., case], "type": "suite" | "case", "outcome": pass|fail|skip|todo }
//
// Exits 0 with one line when the lists are equal, 1 with every difference when they are not or
// the mapping is wrong, and 2 for a wrong call or a list it cannot read.
//
// What is compared:
// - Every `case` row. A row listed twice counts twice.
// - A suite skipped whole: a `suite` row with outcome `skip` and no case row beneath it in its own
//   list. The built-in runner lists such a describe alone and Vitest lists each case inside it as
//   skipped, so in both lists the suite counts as one row and the cases beneath it are left out.
// - No other `suite` row. The runners disagree on them (a describe whose cases all skip passes in
//   one and is skipped in the other), and a suite holds nothing a case row does not show.
//
// The mapping is for subtests, which Vitest does not have: the built-in runner lists a parent
// case and each `t.test` beneath it. It is a reviewed file, per test file, of entries:
//   { "from": [names], "to": [names] }                  an old row, carried by this new row
//   { "from": [names], "to": null, "reason": "..." }    an old row with no new row
//   { "from": [names], "to": null, "reason": "...", "rows": n }
//                                                       n old rows of one name, none with a new row
//   { "from": null, "to": [names], "reason": "..." }    a new row the change adds
// `from` must match exactly one case row of the old list, or exactly `rows` of them, and an added
// `to` exactly one case row of the new list that the old list, once mapped, does not carry. An old
// row keeps its outcome.
//
// The path map is for a change that moves test files. It is a reviewed file, one object of
// `"old path": "new path"`. Every old row in a mapped file is compared under its new path, so a
// case the move dropped or doubled still shows. Each old path must be a file of the old list, and
// no two files of the old list may end at one path, which could hide a dropped case. The
// mapping still names a file by its old path.

const { readFileSync } = require('node:fs')

const OUTCOMES = new Set(['pass', 'fail', 'skip', 'todo'])
const TYPES = new Set(['suite', 'case'])

const EXIT_DIFFERENT = 1
const EXIT_UNUSABLE = 2

class UnusableInput extends Error {}

function isNames(value) {
  return Array.isArray(value) && value.length > 0 && value.every((name) => typeof name === 'string')
}

function parseRow(line) {
  let row
  try {
    row = JSON.parse(line)
  } catch {
    return 'not JSON'
  }
  if (typeof row?.file !== 'string' || row.file === '') {
    return 'no "file"'
  }
  if (!isNames(row.names)) {
    return '"names" is not a list of names'
  }
  if (!TYPES.has(row.type)) {
    return `unknown "type" ${JSON.stringify(row.type)}`
  }
  if (!OUTCOMES.has(row.outcome)) {
    return `unknown "outcome" ${JSON.stringify(row.outcome)}`
  }
  return { file: row.file, names: row.names, type: row.type, outcome: row.outcome }
}

/** The rows of a case list; throws naming the first line that is not one. */
function parseCaseList(text, source) {
  const rows = []
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') {
      continue
    }
    const row = parseRow(line)
    if (typeof row === 'string') {
      throw new UnusableInput(`${source}:${index + 1}: ${row}`)
    }
    rows.push(row)
  }
  return rows
}

function shown(file, names) {
  return [file, ...names].join(' > ')
}

function sameNames(a, b) {
  return a.length === b.length && a.every((name, index) => name === b[index])
}

function isBeneath(row, suite) {
  return (
    row.file === suite.file &&
    row.names.length > suite.names.length &&
    sameNames(row.names.slice(0, suite.names.length), suite.names)
  )
}

/** The suites a list reports as skipped with none of their cases listed. */
function suitesSkippedWhole(rows) {
  const cases = rows.filter((row) => row.type === 'case')
  return rows.filter(
    (row) =>
      row.type === 'suite' && row.outcome === 'skip' && !cases.some((c) => isBeneath(c, row)),
  )
}

function mappingShapeError(mapping) {
  if (mapping === null || typeof mapping !== 'object' || Array.isArray(mapping)) {
    return 'the mapping is not an object of test files'
  }
  for (const [file, entries] of Object.entries(mapping)) {
    if (!Array.isArray(entries)) {
      return `${file}: its entries are not a list`
    }
    for (const [index, entry] of entries.entries()) {
      const from = entry?.from
      const to = entry?.to
      const wellFormed =
        (from === null || isNames(from)) &&
        (to === null || isNames(to)) &&
        !(from === null && to === null)
      if (!wellFormed) {
        return `${file}: entry ${index + 1} needs "from" and "to", each a list of names or null, and not both null`
      }
      const rows = entry.rows
      const dropsSeveral = from !== null && to === null && Number.isInteger(rows) && rows >= 2
      if (rows !== undefined && !dropsSeveral) {
        return `${file}: entry ${index + 1} has "rows", which is a whole number of 2 or more on an entry that drops old rows`
      }
    }
  }
  return null
}

function hasReason(entry) {
  return typeof entry.reason === 'string' && entry.reason.trim() !== ''
}

/** The one unclaimed case row an entry names, or the error that it has none or several. */
function claimRow(cases, claimed, file, names, list) {
  const matches = cases.filter((row) => row.file === file && sameNames(row.names, names))
  if (matches.length !== 1) {
    const count = matches.length === 0 ? 'no row' : `${matches.length} rows`
    return { error: `${shown(file, names)}: matches ${count} of the ${list} list` }
  }
  if (claimed.has(matches[0])) {
    return { error: `${shown(file, names)}: mapped by more than one entry` }
  }
  claimed.add(matches[0])
  return { row: matches[0] }
}

/** The `count` unclaimed old case rows a dropping entry names, or the error that there are not `count`. */
function claimRows(cases, claimed, file, names, count) {
  const matches = cases.filter((row) => row.file === file && sameNames(row.names, names))
  if (matches.length !== count) {
    return {
      error: `${shown(file, names)}: matches ${plural(matches.length, 'row')} of the old list, not the ${count} its entry drops`,
    }
  }
  if (matches.some((row) => claimed.has(row))) {
    return { error: `${shown(file, names)}: mapped by more than one entry` }
  }
  for (const row of matches) {
    claimed.add(row)
  }
  return { rows: matches }
}

/**
 * Applies a mapping to both lists' case rows: old rows renamed or dropped, declared new rows
 * taken out of the new list. Every entry is checked against the lists as they were read.
 */
function applyMapping(beforeCases, afterCases, mapping) {
  const shapeError = mappingShapeError(mapping)
  if (shapeError) {
    return { before: beforeCases, after: afterCases, errors: [shapeError], applied: 0 }
  }
  const errors = []
  const claimed = new Set()
  const renamed = new Map()
  const added = []
  let applied = 0
  for (const [file, entries] of Object.entries(mapping)) {
    for (const entry of entries) {
      const named = shown(file, entry.from ?? entry.to)
      if (entry.from === null) {
        if (!hasReason(entry)) {
          errors.push(`${named}: "from": null needs a "reason"`)
          continue
        }
        const { row, error } = claimRow(afterCases, claimed, file, entry.to, 'new')
        if (error) {
          errors.push(error)
        } else {
          added.push(row)
          applied += 1
        }
        continue
      }
      if (entry.to === null && !hasReason(entry)) {
        errors.push(`${named}: "to": null needs a "reason"`)
        continue
      }
      if (entry.rows !== undefined) {
        const { rows, error } = claimRows(beforeCases, claimed, file, entry.from, entry.rows)
        if (error) {
          errors.push(error)
          continue
        }
        for (const row of rows) {
          renamed.set(row, null)
        }
        applied += 1
        continue
      }
      const { row, error } = claimRow(beforeCases, claimed, file, entry.from, 'old')
      if (error) {
        errors.push(error)
      } else {
        renamed.set(row, entry.to)
        applied += 1
      }
    }
  }
  const before = beforeCases
    .filter((row) => renamed.get(row) !== null)
    .map((row) => (renamed.has(row) ? { ...row, names: renamed.get(row) } : row))
  for (const row of added) {
    if (before.some((old) => old.file === row.file && sameNames(old.names, row.names))) {
      errors.push(`${shown(row.file, row.names)}: the old list has this row, so it is not added`)
    }
  }
  const after = afterCases.filter((row) => !added.includes(row))
  return { before, after, errors, applied }
}

function tally(rows) {
  const outcomes = new Map()
  for (const row of rows) {
    const key = JSON.stringify([row.type, row.file, row.names])
    const entry = outcomes.get(key) ?? { row, outcomes: [] }
    entry.outcomes.push(row.outcome)
    outcomes.set(key, entry)
  }
  return outcomes
}

/** Removes from both sorted outcome lists the outcomes they share, one for one. */
function withoutShared(before, after) {
  const left = [...after]
  const onlyBefore = []
  for (const outcome of before) {
    const index = left.indexOf(outcome)
    if (index === -1) {
      onlyBefore.push(outcome)
    } else {
      left.splice(index, 1)
    }
  }
  return [onlyBefore, left]
}

function label(row, outcome) {
  const marked = row.type === 'suite' ? 'skipped suite' : outcome
  return `${shown(row.file, row.names)} [${marked}]`
}

/** Identical lines folded into one with its count, in a stable order. */
function counted(lines) {
  const counts = new Map()
  for (const line of lines) {
    counts.set(line, (counts.get(line) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([line, count]) => (count > 1 ? `${line} ×${count}` : line))
}

function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`
}

/** Why a path map cannot be used on a list, one line each. */
function pathMapErrors(paths, rows) {
  if (paths === null || typeof paths !== 'object' || Array.isArray(paths)) {
    return ['the path map is not an object of old path to new path']
  }
  const files = new Set(rows.map((row) => row.file))
  // Where each file of the old list ends up, to find two that would share a path.
  const arrivals = new Map(
    [...files].filter((file) => !Object.hasOwn(paths, file)).map((file) => [file, file]),
  )
  const errors = []
  for (const [from, to] of Object.entries(paths)) {
    if (typeof to !== 'string' || to === '') {
      errors.push(`${from}: the new path is not a path`)
    } else if (!files.has(from)) {
      errors.push(`${from}: the old list has no row in this file`)
    } else if (arrivals.has(to)) {
      errors.push(`${from}: ${arrivals.get(to)} already ends at ${to}`)
    } else {
      arrivals.set(to, from)
    }
  }
  return errors
}

/**
 * The mapping keyed by each file's new path. A mapping names a file by its old path, and the rows
 * it is applied to already carry the new one.
 */
function mappingUnderNewPaths(mapping, paths) {
  if (paths === null || mapping === null || typeof mapping !== 'object' || Array.isArray(mapping)) {
    return mapping
  }
  const moved = {}
  for (const [file, entries] of Object.entries(mapping)) {
    const target = Object.hasOwn(paths, file) ? paths[file] : file
    const earlier = moved[target]
    moved[target] =
      Array.isArray(earlier) && Array.isArray(entries) ? [...earlier, ...entries] : entries
  }
  return moved
}

/** Mapping entries keyed by a moved file's new path, which would be read as rows of that file. */
function newPathKeyErrors(mapping, paths) {
  if (paths === null || mapping === null || typeof mapping !== 'object' || Array.isArray(mapping)) {
    return []
  }
  const oldPathOf = new Map(Object.entries(paths).map(([from, to]) => [to, from]))
  return Object.keys(mapping)
    .filter((file) => oldPathOf.has(file) && !Object.hasOwn(paths, file))
    .map((file) => `${file}: a mapping names a moved file by its old path, ${oldPathOf.get(file)}`)
}

function notCompared(errors, kind) {
  return {
    equal: false,
    errors,
    errorsTitle: kind === 'mapping error' ? 'Mapping errors' : 'Path map errors',
    missing: [],
    extra: [],
    changed: [],
    summary: `case lists not compared: ${plural(errors.length, kind)}`,
  }
}

/**
 * Compares two lists of rows. `mapping` is the parsed mapping file and `paths` the parsed path
 * map, where there is one.
 */
function compare(originalRows, afterRows, mapping = null, paths = null) {
  const pathErrors = paths === null ? [] : pathMapErrors(paths, originalRows)
  if (pathErrors.length > 0) {
    return notCompared(pathErrors, 'path map error')
  }
  const moved = (row) =>
    paths !== null && Object.hasOwn(paths, row.file) ? { ...row, file: paths[row.file] } : row
  const beforeRows = originalRows.map(moved)
  const skippedWhole = [...suitesSkippedWhole(beforeRows), ...suitesSkippedWhole(afterRows)]
  const isCase = (row) => row.type === 'case'
  const keyErrors = newPathKeyErrors(mapping, paths)
  if (keyErrors.length > 0) {
    return notCompared(keyErrors, 'mapping error')
  }
  const cases = { before: beforeRows.filter(isCase), after: afterRows.filter(isCase) }
  const mappedCases = mapping
    ? applyMapping(cases.before, cases.after, mappingUnderNewPaths(mapping, paths))
    : { ...cases, errors: [], applied: 0 }
  if (mappedCases.errors.length > 0) {
    return notCompared(mappedCases.errors, 'mapping error')
  }
  const mapped = { ...mappedCases, pathsMapped: paths === null ? 0 : Object.keys(paths).length }

  const inSkippedSuite = (row) => skippedWhole.some((suite) => isBeneath(row, suite))
  const isSkippedWhole = (row) =>
    row.type === 'suite' &&
    row.outcome === 'skip' &&
    skippedWhole.some((suite) => suite.file === row.file && sameNames(suite.names, row.names))
  const comparable = (cases, rows) => [
    ...cases.filter((row) => !inSkippedSuite(row)),
    ...rows.filter(isSkippedWhole),
  ]
  const before = comparable(mapped.before, beforeRows)
  const after = comparable(mapped.after, afterRows)

  const beforeTally = tally(before)
  const afterTally = tally(after)
  const missing = []
  const extra = []
  const changed = []
  for (const key of new Set([...beforeTally.keys(), ...afterTally.keys()])) {
    const row = (beforeTally.get(key) ?? afterTally.get(key)).row
    const [onlyBefore, onlyAfter] = withoutShared(
      [...(beforeTally.get(key)?.outcomes ?? [])].sort(),
      [...(afterTally.get(key)?.outcomes ?? [])].sort(),
    )
    const paired = Math.min(onlyBefore.length, onlyAfter.length)
    for (let index = 0; index < paired; index += 1) {
      changed.push(`${shown(row.file, row.names)}: ${onlyBefore[index]} -> ${onlyAfter[index]}`)
    }
    missing.push(...onlyBefore.slice(paired).map((outcome) => label(row, outcome)))
    extra.push(...onlyAfter.slice(paired).map((outcome) => label(row, outcome)))
  }

  const equal = missing.length + extra.length + changed.length === 0
  const caseCount = (rows) => rows.filter(isCase).length
  return {
    equal,
    errors: [],
    missing: missing.sort(),
    extra: extra.sort(),
    changed: changed.sort(),
    summary: equal
      ? equalSummary(before, mapped, afterRows.filter(isCase).filter(inSkippedSuite).length)
      : `case lists differ: ${missing.length} missing from after, ${extra.length} extra in after, ` +
        `${plural(changed.length, 'outcome')} changed ` +
        `(${plural(caseCount(before), 'case')} before, ${caseCount(after)} after)`,
  }
}

function equalSummary(compared, mapped, casesNotCompared) {
  const cases = compared.filter((row) => row.type === 'case')
  const suites = compared.length - cases.length
  const files = new Set(compared.map((row) => row.file)).size
  const parts = [`${plural(cases.length, 'case')} in ${plural(files, 'file')}`]
  if (mapped.applied > 0) {
    parts.push(`${plural(mapped.applied, 'mapping entry', 'mapping entries')} applied`)
  }
  if (mapped.pathsMapped > 0) {
    parts.push(`${plural(mapped.pathsMapped, 'path')} mapped`)
  }
  if (suites > 0) {
    const inside = `${plural(casesNotCompared, 'case')} inside not compared`
    parts.push(`${plural(suites, 'suite')} skipped whole (${inside})`)
  }
  return `case lists equal: ${parts.join(', ')}`
}

function render(result) {
  const lines = [result.summary]
  for (const [title, entries] of [
    [result.errorsTitle ?? 'Mapping errors', result.errors],
    ['Missing from after', result.missing],
    ['Extra in after', result.extra],
    ['Outcome changed', result.changed],
  ]) {
    if (entries.length > 0) {
      lines.push('', `${title} (${entries.length}):`, ...counted(entries).map((e) => `  ${e}`))
    }
  }
  return `${lines.join('\n')}\n`
}

const USAGE =
  'usage: node tooling/test-placement/case-list.cjs compare <before.jsonl> <after.jsonl> [--mapping <mapping.json>] [--paths <paths.json>]'

function parseArguments(argv) {
  const [command, ...rest] = argv
  const lists = []
  const files = { '--mapping': null, '--paths': null }
  for (let index = 0; index < rest.length; index += 1) {
    if (Object.hasOwn(files, rest[index]) && rest[index + 1]) {
      files[rest[index]] = rest[index + 1]
      index += 1
    } else if (rest[index].startsWith('--')) {
      throw new UnusableInput(USAGE)
    } else {
      lists.push(rest[index])
    }
  }
  if (command !== 'compare' || lists.length !== 2) {
    throw new UnusableInput(USAGE)
  }
  return { before: lists[0], after: lists[1], mapping: files['--mapping'], paths: files['--paths'] }
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    throw new UnusableInput(`cannot read ${path}: ${error.code ?? error.message}`)
  }
}

function readJson(path) {
  try {
    return JSON.parse(readText(path))
  } catch (error) {
    if (error instanceof UnusableInput) {
      throw error
    }
    throw new UnusableInput(`${path} is not JSON: ${error.message}`)
  }
}

/** A mapping or path-map file. One that holds `null` or `false` would read as no file given. */
function readMap(path) {
  const parsed = readJson(path)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UnusableInput(`${path} does not hold an object`)
  }
  return parsed
}

function main(argv) {
  const options = parseArguments(argv)
  const before = parseCaseList(readText(options.before), options.before)
  const after = parseCaseList(readText(options.after), options.after)
  const mapping = options.mapping ? readMap(options.mapping) : null
  const paths = options.paths ? readMap(options.paths) : null
  return compare(before, after, mapping, paths)
}

module.exports = { compare, parseCaseList }

if (require.main === module) {
  try {
    const result = main(process.argv.slice(2))
    process.stdout.write(render(result))
    process.exitCode = result.equal ? 0 : EXIT_DIFFERENT
  } catch (error) {
    if (!(error instanceof UnusableInput)) {
      throw error
    }
    process.stderr.write(`${error.message}\n`)
    process.exitCode = EXIT_UNUSABLE
  }
}
