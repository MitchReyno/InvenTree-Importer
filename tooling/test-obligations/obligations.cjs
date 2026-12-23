'use strict'

// Which source files owe a test of each kind, and whether each has it. See TESTING.md, "What a
// change ships".

const { existsSync, readFileSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

const { classOf } = require('./classify.cjs')
const { importGraph, namesPath, stringLiterals } = require('./imports.cjs')
const { PACKAGES, inventory, packageOf, sourceTree } = require('./inventory.cjs')
const { isUnitLevelTest, projectOfTest } = require('./levels.cjs')
const { OWED, owesOnlyIntegration, triggerReader } = require('./triggers.cjs')

// The kinds of test a file can owe, with the words for each in a message.
const KINDS = ['unit-test', 'integration-test', 'functional-test']
const NOUNS = {
  'unit-test': 'unit test',
  'integration-test': 'integration test',
  'functional-test': 'functional test',
}
const WITH_ARTICLE = {
  'unit-test': 'a unit test',
  'integration-test': 'an integration test',
  'functional-test': 'a functional test',
}
const SUFFIXES = {
  'unit-test': '',
  'integration-test': '.integration',
  'functional-test': '.functional',
}

// The projects whose tests prove an integration or functional obligation. A file no such project
// of its package runs proves nothing, whatever its name says. A frontend file owes neither.
const PROVING_PROJECTS = {
  'integration-test': ['integration'],
  'functional-test': ['functional', 'functional-serial'],
}

// A process's main file, which is all an entry point may be.
const MAIN_FILE = /(?:^|[/-])main\.ts$/

const TEST_FILE = /\.test\.tsx?$/

function stemOf(file) {
  return basename(file).replace(/\.tsx?$/, '')
}

/**
 * Each test file under `src` with the source file it sits beside: the one in its directory whose
 * stem, then a dot, starts the test's name. The longest such stem owns the test.
 */
function testsBeside(sources, tests) {
  const byDirectory = new Map()
  for (const source of sources) {
    const directory = dirname(source)
    byDirectory.set(directory, [...(byDirectory.get(directory) ?? []), source])
  }
  const owned = new Map(sources.map((source) => [source, []]))
  for (const test of tests) {
    const name = basename(test)
    const owners = (byDirectory.get(dirname(test)) ?? []).filter((source) =>
      name.startsWith(`${stemOf(source)}.`),
    )
    if (owners.length > 0) {
      const owner = owners.reduce((longest, source) =>
        stemOf(source).length > stemOf(longest).length ? source : longest,
      )
      owned.get(owner).push(test)
    }
  }
  return owned
}

/** The name of the test file that would meet a file's obligation of a kind, beside it. */
function testName(file, kind) {
  return `${stemOf(file)}${SUFFIXES[kind]}.test.${file.endsWith('.tsx') ? 'tsx' : 'ts'}`
}

/** Whether a package-relative test file is of the kind that proves an obligation. */
function provesKind(name, test, kind) {
  if (kind === 'unit-test') {
    return isUnitLevelTest(name, test)
  }
  return name !== 'frontend' && PROVING_PROJECTS[kind].includes(projectOfTest(name, test))
}

/**
 * How a package's tests reach its files. `reaches(test, file, kind)` holds when the test loads
 * the file at run time, directly or through other files of the package; or, for a functional
 * test, when the test or a file it loads names the file's path in a string, which is how a test
 * starts a worker or a child process.
 */
function reachReader(root, name) {
  const packageDirectory = join(root, PACKAGES[name].directory)
  const graph = importGraph(root, name)
  const strings = new Map()

  function stringsOf(file) {
    if (!strings.has(file)) {
      const readable = /\.[cm]?[jt]sx?$/.test(file)
      const text = readable ? readFileSync(join(packageDirectory, file), 'utf8') : ''
      strings.set(file, stringLiterals(text, file))
    }
    return strings.get(file)
  }

  function starts(test, file) {
    return [test, ...graph.closure(test)].some((from) =>
      stringsOf(from).some((literal) => namesPath(from, literal, file)),
    )
  }

  function reaches(test, file, kind) {
    return graph.reaches(test, file) || (kind === 'functional-test' && starts(test, file))
  }

  return { reaches, starts }
}

/** Why a file's tests do not meet its obligation of a kind, in one line. */
function unmetReason(kind, tests, proving) {
  const named = (files) => files.map((test) => basename(test)).join(', ')
  if (proving.length > 0) {
    const fault = kind === 'unit-test' ? 'does not import it at run time' : 'does not reach it'
    return `${named(proving)} ${fault}`
  }
  if (kind === 'unit-test' && tests.length > 0) {
    return `${named(tests)} is not a unit test of its package`
  }
  return `no ${NOUNS[kind]} beside it`
}

/** What is wrong with a register link from a file to a test, or null when the test proves it. */
function linkProblem(root, name, reach, { file, test }, kinds) {
  const { directory } = PACKAGES[name]
  const owner = test.split('/').includes('..') ? null : packageOf(test)
  if (owner === null || owner.name !== name) {
    return `${test} is not a test of ${directory}`
  }
  if (!TEST_FILE.test(test) || !existsSync(join(root, test))) {
    return `${test} is not a test file that exists`
  }
  const kind = kinds.find((candidate) => provesKind(name, owner.file, candidate))
  if (kind === undefined) {
    return `${test} is not ${kinds.map((candidate) => WITH_ARTICLE[candidate]).join(' or ')}`
  }
  return reach.reaches(owner.file, file, kind) ? null : `${test} does not reach it`
}

/**
 * What a package's files owe, from the tree and the register.
 *
 * `owed` holds one item for each file and kind: the package-relative `file`, the `kind`, the
 * `tests` beside the file, whether the obligation is `met`, `why` not otherwise, and `linked`
 * when a `tested-by` entry was read for it. `logicFiles` counts the files that owe a unit test.
 * `triggers` gives each inventory file's triggers and `entries` the entry points, both by
 * package-relative path. `problems` are the register's entries for this package that do not hold.
 */
function packageObligations(root, name, register) {
  const { directory } = PACKAGES[name]
  const inPackage = ({ file }) => packageOf(file)?.name === name
  const local = (path) => path.slice(directory.length + 1)
  const sources = inventory(root, name)
  const known = new Set(sources)
  const tests = sourceTree(root, name).filter((file) => TEST_FILE.test(file))
  const beside = testsBeside(sources, tests)
  const reach = reachReader(root, name)
  const reader = triggerReader(root, name, register)
  const problems = []
  const report = (rule, file, message) => problems.push({ rule, file, message })

  const entries = new Map()
  for (const entry of register.entryPoints.filter(inPackage)) {
    const file = local(entry.file)
    if (entries.has(file)) {
      report('entry-point', entry.file, 'listed as an entry point twice. Keep one test')
      continue
    }
    if (!MAIN_FILE.test(file)) {
      report('entry-point', entry.file, 'an entry point is a main.ts or *-main.ts file')
      continue
    }
    entries.set(file, entry.test)
    if (!known.has(file)) {
      report('entry-point', entry.file, 'listed as an entry point, and is not a source file')
      continue
    }
    const link = { file, test: entry.test }
    const problem =
      linkProblem(root, name, reach, link, ['functional-test']) ??
      (reach.starts(packageOf(entry.test).file, file)
        ? null
        : `${entry.test} does not name its path`)
    if (problem !== null) {
      report(
        'entry-point',
        entry.file,
        `an entry point names the functional test that starts it: ${problem}`,
      )
    }
  }

  const links = new Map()
  for (const link of register.testedBy.filter(inPackage)) {
    const key = `${local(link.file)} ${link.kind}`
    if (links.has(key)) {
      report('tested-by', link.file, `has two tested-by entries for ${link.kind}. Keep one`)
      continue
    }
    links.set(key, link)
  }

  const owed = []
  const triggers = new Map()
  let logicFiles = 0
  for (const file of sources) {
    const text = readFileSync(join(root, directory, file), 'utf8')
    const found = reader.triggersOf(file, text)
    triggers.set(file, found)
    if (entries.has(file)) {
      continue
    }
    const kinds = new Set(found.map((trigger) => OWED[trigger]))
    const logic = classOf(text, `${directory}/${file}`) === 'logic'
    if (logic && !owesOnlyIntegration(name, file)) {
      kinds.add('unit-test')
      logicFiles += 1
    }
    const besideFile = [...beside.get(file)].sort()
    for (const kind of KINDS.filter((candidate) => kinds.has(candidate))) {
      const proving = besideFile.filter((test) => provesKind(name, test, kind))
      const link = links.get(`${file} ${kind}`)
      links.delete(`${file} ${kind}`)
      const besideMet = proving.some((test) => reach.reaches(test, file, kind))
      const problem = link
        ? linkProblem(root, name, reach, { file, test: link.test }, [kind])
        : null
      if (link && problem !== null) {
        report('tested-by', link.file, `a tested-by entry for ${kind}: ${problem}`)
      }
      const met = besideMet || (link !== undefined && problem === null)
      owed.push({
        file,
        kind,
        tests: besideFile,
        met,
        why: met ? null : unmetReason(kind, besideFile, proving),
        linked: link !== undefined,
      })
    }
  }
  for (const link of links.values()) {
    const what = KINDS.includes(link.kind)
      ? `does not owe ${link.kind}`
      : `${link.kind} is not a kind`
    report('tested-by', link.file, `a tested-by entry for a file that ${what}. Remove it`)
  }
  return { owed, logicFiles, triggers, entries, problems }
}

/**
 * Every file of a package that owes a unit test: its package-relative `file`, the `tests` beside it, whether one
 * of them is a unit test that reaches it (`met`), and `why` not otherwise.
 */
function unitObligations(root, name) {
  const register = { queryHelpers: [], transportFiles: [], entryPoints: [], testedBy: [] }
  return packageObligations(root, name, register)
    .owed.filter(({ kind }) => kind === 'unit-test')
    .map(({ file, tests, met, why }) => ({ file, tests, met, why }))
}

module.exports = {
  KINDS,
  NOUNS,
  packageObligations,
  testName,
  unitObligations,
}
