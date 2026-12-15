'use strict'

// The checks on intake-server/clock-rule.json that lint cannot make, run by the tooling test on
// the tree: every disable comment for the clock's rules is counted by a `realTime` entry, and only
// the listed entry points install the clock, first. See intake-server/CODE_GUIDELINES.md.

const fs = require('node:fs')
const path = require('node:path')

const PACKAGE = 'intake-server'
const SOURCE = 'intake-server/src'
// The rules the clock's reads and imports are refused by. Matched as part of a name, so a plugin's
// rule of the same name counts too.
const CLOCK_RULES = ['no-restricted-properties', 'no-restricted-syntax', 'no-restricted-imports']

function sourceFiles(root, dir = SOURCE) {
  const found = []
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`
    if (entry.isDirectory()) found.push(...sourceFiles(root, file))
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) found.push(file)
  }
  return found
}

/**
 * Every disable comment for the clock's rules that a `realTime` entry does not count: one outside
 * a listed file, a file whose number of them differs from its entry, or one with no reason.
 */
function disableFailures(root, realTime) {
  const failures = []
  const expected = new Map(realTime.map((entry) => [`${PACKAGE}/${entry.file}`, entry]))
  const directive = /eslint-disable(?:-next-line|-line)?\b([^\n*]*)/g
  const counted = new Map()
  for (const file of sourceFiles(root)) {
    let count = 0
    for (const match of fs.readFileSync(path.join(root, file), 'utf8').matchAll(directive)) {
      const [rules, reason = ''] = match[1].split('--')
      // A comment that names no rule disables every rule.
      if (rules.trim() !== '' && !CLOCK_RULES.some((rule) => rules.includes(rule))) continue
      count += 1
      if (!/^\s*real time: \S/.test(reason))
        failures.push(
          `${file}: a disable comment for the clock rules needs "-- real time: <reason>"`,
        )
    }
    if (count > 0) counted.set(file, count)
  }
  for (const [file, count] of counted) {
    const entry = expected.get(file)
    if (!entry) failures.push(`${file}: ${count} disable comment(s) with no realTime entry`)
    else if (entry.reads !== count)
      failures.push(`${file}: ${count} disable comment(s), realTime says ${entry.reads}`)
  }
  for (const [file, entry] of expected) {
    if (!counted.has(file)) failures.push(`${file}: realTime says ${entry.reads}, found none`)
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '')
      failures.push(`${file}: realTime entry has no reason`)
  }
  return failures
}

const INSTALL_MODULE = `${PACKAGE}/src/time/install.ts`

/** The module a source's first import or re-export loads, when that is a bare import. */
function firstLoaded(file, text) {
  const ts = require('typescript')
  const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false)
  const first = parsed.statements.find(
    (statement) =>
      ts.isImportDeclaration(statement) ||
      (ts.isExportDeclaration(statement) && statement.moduleSpecifier),
  )
  // Only a bare import counts: one that binds a name is there for what it imports.
  return first && ts.isImportDeclaration(first) && !first.importClause
    ? first.moduleSpecifier.text
    : null
}

/** Entry points whose first import does not install the clock, so a later import may read it first. */
function installFailures(root, entryPoints) {
  const failures = []
  for (const file of entryPoints) {
    const source = path.join(root, PACKAGE, file)
    if (!fs.existsSync(source)) {
      failures.push(`entry point ${file}: no such file`)
      continue
    }
    const specifier = firstLoaded(source, fs.readFileSync(source, 'utf8'))
    const loaded =
      specifier?.startsWith('#/') === true
        ? `${PACKAGE}/src/${specifier.slice(2)}`
        : specifier?.startsWith('.') === true
          ? path.relative(root, path.resolve(path.dirname(source), specifier)).replaceAll('\\', '/')
          : null
    if (loaded !== INSTALL_MODULE) {
      failures.push(`entry point ${file}: its first import must be '#/time/install.ts'`)
    }
  }
  return failures
}

const INSTALLERS = ['src/time/clock.ts', 'src/time/install.ts', 'src/time/clock.test.ts']
const TEST_HELPERS = 'tests/support/clocks.ts'

function sourcesUnder(directory) {
  if (!fs.existsSync(directory)) return []
  return fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .flatMap((entry) =>
      entry.isFile() && /\.(?:ts|mts|cts|mjs|cjs|js)$/.test(entry.name)
        ? [path.join(entry.parentPath, entry.name)]
        : [],
    )
}

/**
 * Files that name `installClock` or the install module without being allowed to. A text search, so
 * it covers every import form at once; a comment that names either is refused too.
 */
function ownershipFailures(root, entryPoints) {
  const allowed = new Set([...INSTALLERS, ...entryPoints])
  const failures = []
  for (const top of ['src', 'tests']) {
    for (const source of sourcesUnder(path.join(root, PACKAGE, top)).sort()) {
      const file = path.relative(path.join(root, PACKAGE), source).replaceAll('\\', '/')
      const text = fs.readFileSync(source, 'utf8')
      const isTest = /\.test\.[cm]?ts$/.test(file)
      const mayInstall = allowed.has(file)
      if (text.includes('installClock') && !INSTALLERS.includes(file) && file !== TEST_HELPERS) {
        failures.push(`${file}: only src/time and ${TEST_HELPERS} may name installClock`)
      }
      // A suffix such as `?again` loads the module a second time.
      const namesInstall =
        /time\/install(?:\.ts)?(?:[?#][^'"`]*)?['"`]/.test(text) ||
        (file.startsWith('src/time/') &&
          /['"`]\.\/install(?:\.ts)?(?:[?#][^'"`]*)?['"`]/.test(text))
      if (namesInstall && !mayInstall) {
        failures.push(`${file}: only an entry point may load time/install.ts`)
      }
    }
  }
  return failures
}

module.exports = { disableFailures, installFailures, ownershipFailures }
