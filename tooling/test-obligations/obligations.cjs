'use strict'

// Which source files owe a unit test, and whether each has one. See TESTING.md, "What a change
// ships".

const { readFileSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

const { classOf } = require('./classify.cjs')
const { importGraph } = require('./imports.cjs')
const { PACKAGES, inventory, sourceTree } = require('./inventory.cjs')
const { isUnitLevelTest } = require('./levels.cjs')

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

/** Why a logic file's tests do not meet its obligation, in one line. */
function unmetReason(file, tests, unitTests) {
  if (tests.length === 0) {
    return 'no unit test beside it'
  }
  if (unitTests.length === 0) {
    const names = tests.map((test) => basename(test)).join(', ')
    return `${names} is not a unit test of its package`
  }
  const names = unitTests.map((test) => basename(test)).join(', ')
  return `${names} does not import it at run time`
}

/**
 * Every logic file of a package: its package-relative `file`, the `tests` beside it, whether one
 * of them is a unit test that reaches it (`met`), and `why` not otherwise.
 */
function unitObligations(root, name) {
  const { directory } = PACKAGES[name]
  const sources = inventory(root, name)
  const tests = sourceTree(root, name).filter((file) => TEST_FILE.test(file))
  const beside = testsBeside(sources, tests)
  const graph = importGraph(root, name)
  const found = []
  for (const file of sources) {
    const text = readFileSync(join(root, directory, file), 'utf8')
    if (classOf(text, `${directory}/${file}`) !== 'logic') {
      continue
    }
    const besideFile = beside.get(file).sort()
    const unitTests = besideFile.filter((test) => isUnitLevelTest(name, test))
    const met = unitTests.some((test) => graph.reaches(test, file))
    found.push({
      file,
      tests: besideFile,
      met,
      why: met ? null : unmetReason(file, besideFile, unitTests),
    })
  }
  return found
}

module.exports = { stemOf, unitObligations }
