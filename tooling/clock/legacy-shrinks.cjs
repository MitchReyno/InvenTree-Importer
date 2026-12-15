'use strict'

// `node tooling/clock/legacy-shrinks.cjs <base-sha>`: the list of files that still read time
// directly (`legacy` in intake-server/clock-rule.json) may only shrink against the pull request's
// base. Also holds the list's other checks, which the tooling test runs on the tree: stale entries,
// counted disables, and that only the listed entry points install the clock, first. See the
// inject-the-clock design and intake-server/CODE_GUIDELINES.md.

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const RULE_FILE = 'intake-server/clock-rule.json'
const PACKAGE = 'intake-server'
const SOURCE = 'intake-server/src'
// The rules the clock's reads and imports are refused by. Matched as part of a name, so a plugin's
// rule of the same name counts too.
const CLOCK_RULES = ['no-restricted-properties', 'no-restricted-syntax', 'no-restricted-imports']

/**
 * Every listed path the base does not allow. `baseLegacy` is null when the base has no list; then
 * a path must already be a file there. A path git reports as renamed from a listed file takes that
 * file's place, once.
 */
function compare({ baseLegacy, headLegacy, renamedFrom, existsAtBase }) {
  const failures = []
  if (baseLegacy === null) {
    for (const file of headLegacy) {
      if (!existsAtBase(file)) failures.push(`legacy ${file}: not a file at the base commit`)
    }
    return failures
  }
  const allowed = new Set(baseLegacy)
  const used = new Set()
  for (const file of headLegacy) {
    if (allowed.has(file)) continue
    const was = renamedFrom.get(file)
    if (was !== undefined && allowed.has(was) && !used.has(was) && !headLegacy.includes(was)) {
      used.add(was)
      continue
    }
    failures.push(`legacy ${file}: not listed at the base commit`)
  }
  return failures
}

function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function requireCommit(cwd, base) {
  if (!/^[0-9a-f]{7,64}$/i.test(base ?? '')) throw new Error(`not a commit SHA: ${base}`)
  if (git(cwd, ['cat-file', '-e', `${base}^{commit}`]).status === 0) return
  const fetched = git(cwd, ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', base])
  if (fetched.status !== 0) throw new Error(`cannot fetch ${base}: ${fetched.stderr.trim()}`)
  if (git(cwd, ['cat-file', '-e', `${base}^{commit}`]).status !== 0)
    throw new Error(`cannot read ${base}`)
}

/** The base's list, or null when that commit has no rule file. */
function baseLegacy(cwd, base) {
  if (git(cwd, ['cat-file', '-e', `${base}:${RULE_FILE}`]).status !== 0) return null
  const shown = git(cwd, ['show', `${base}:${RULE_FILE}`])
  if (shown.status !== 0)
    throw new Error(`cannot read ${RULE_FILE} at ${base}: ${shown.stderr.trim()}`)
  return JSON.parse(shown.stdout).legacy ?? []
}

/**
 * New path to old path, both relative to the package, for files git reports as renamed between the
 * base and the working tree. Git sees only files it tracks, so a moved file must be staged.
 */
function renames(cwd, base) {
  const diff = git(cwd, [
    'diff',
    '--name-status',
    '-M',
    '--diff-filter=R',
    '-z',
    base,
    '--',
    SOURCE,
  ])
  if (diff.status !== 0) throw new Error(`cannot diff against ${base}: ${diff.stderr.trim()}`)
  const fields = diff.stdout.split('\0')
  const found = new Map()
  for (let index = 0; index + 2 < fields.length; index += 3) {
    found.set(
      path.posix.relative(PACKAGE, fields[index + 2]),
      path.posix.relative(PACKAGE, fields[index + 1]),
    )
  }
  return found
}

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

/**
 * Every listed file that should leave the list: one that does not exist, or one the clock's read
 * rules no longer report. `lint` takes repository paths and returns each path's report count.
 */
async function staleFailures(root, legacy, lint) {
  const failures = []
  const present = []
  for (const file of legacy) {
    if (fs.existsSync(path.join(root, PACKAGE, file))) present.push(file)
    else failures.push(`legacy ${file}: no such file`)
  }
  const counts = await lint(present.map((file) => `${PACKAGE}/${file}`))
  for (const file of present) {
    if ((counts.get(`${PACKAGE}/${file}`) ?? 0) === 0)
      failures.push(`legacy ${file}: reads no time directly; remove it from the list`)
  }
  return failures
}

function main(argv, cwd = process.cwd()) {
  const base = argv[0]
  requireCommit(cwd, base)
  const rule = JSON.parse(fs.readFileSync(path.join(cwd, RULE_FILE), 'utf8'))
  const failures = compare({
    baseLegacy: baseLegacy(cwd, base),
    headLegacy: rule.legacy ?? [],
    renamedFrom: renames(cwd, base),
    existsAtBase: (file) => git(cwd, ['cat-file', '-e', `${base}:${PACKAGE}/${file}`]).status === 0,
  })
  failures.forEach((failure) => console.log(failure))
  console.log(
    failures.length === 0
      ? 'The list of files that read time directly did not grow.'
      : `${failures.length} file(s) added to the list of files that read time directly`,
  )
  return failures.length === 0 ? 0 : 1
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

module.exports = {
  compare,
  disableFailures,
  installFailures,
  main,
  ownershipFailures,
  staleFailures,
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
