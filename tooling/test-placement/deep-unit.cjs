'use strict'

// A deep run's second pass over the unit and component tests: only the files whose seed, step or
// case counts depend on the run profile, at the `deep` counts. The usual pass has already run every
// file, and the rest would only repeat it. See docs/test-runners.md, "Deep runs in CI".
//
// Usage: node tooling/test-placement/deep-unit.cjs list
//        node tooling/test-placement/deep-unit.cjs run (<package> <usual pass's Vitest report>)...
//        node tooling/test-placement/deep-unit.cjs compare <usual log> <deep log>
//
// `list` and `run` find those files from the imports of Git's tracked files. `run` takes the ones
// its job's usual pass ran, so a shard deepens its own files. `compare` fails when a harness
// printed its line in the usual pass and not in the deep one, which is how a file that the imports
// do not show would be noticed.

const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join, posix, relative, resolve, sep } = require('node:path')
const { pathToFileURL } = require('node:url')

const { buildGraph } = require('../impact-analysis/graph.cjs')

const ROOT = join(__dirname, '../..')
const KIT = 'test-kit/src'
const PROFILE = `${KIT}/profile.ts`
const INDEX = `${KIT}/index.ts`
// As vitest-collection.cjs names them.
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

/** The names listed between an import's or export's braces, as the module offers them. */
function listedNames(list, pick) {
  return list
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    .split(',')
    .map((entry) => entry.trim().replace(/^type\s+/, ''))
    .filter(Boolean)
    .map((entry) => entry.split(/\s+as\s+/).at(pick))
}

/** What the test kit's index exports from a module that reads the profile. */
function profileNames(indexText, readers) {
  const names = new Set()
  for (const [, list, module] of indexText.matchAll(
    /export\s*(?:type\s*)?\{([^{}]*)\}\s*from\s*'(\.\/[^']+)'/g,
  )) {
    if (readers.has(posix.join(KIT, module))) {
      listedNames(list, -1).forEach((name) => names.add(name))
    }
  }
  return names
}

/**
 * Whether a file takes one of those names from the test kit's index. Any other form of import or
 * re-export counts, since it could reach them all.
 */
function takesProfile(text, names) {
  const mentions = [...text.matchAll(/['"]@invimport\/test-kit['"]/g)].length
  const named = [
    ...text.matchAll(
      /\b(?:import|export)\s+(?:type\s+)?\{([^{}]*)\}\s*from\s*['"]@invimport\/test-kit['"]/g,
    ),
  ]
  return (
    named.length !== mentions ||
    named.some(([, list]) => listedNames(list, 0).some((name) => names.has(name)))
  )
}

/** Every file that imports one of `start`, at any distance, and those files themselves. */
function importersOf(graph, start) {
  const found = new Set(start)
  for (const file of found) {
    for (const importer of graph.importersOf.get(file) ?? []) {
      // The index offers every name, so its importers are judged by the names they take.
      if (importer !== INDEX) {
        found.add(importer)
      }
    }
  }
  return found
}

/** The test files, of any kind, that read the run profile directly or through a file they import. */
function profileTests(graph, readText) {
  const names = profileNames(readText(INDEX), importersOf(graph, [PROFILE]))
  if (names.size === 0) {
    throw new Error(`deep_unit_no_names: ${INDEX} exports nothing that reads the run profile`)
  }
  const fromIndex = [...(graph.importersOf.get(INDEX) ?? [])].filter((file) =>
    takesProfile(readText(file), names),
  )
  return [...importersOf(graph, [PROFILE, ...fromIndex])]
    .filter((file) => TEST_FILE.test(file))
    .sort()
}

function trackedProfileTests() {
  return profileTests(buildGraph(ROOT, { kind: 'index' }), (file) =>
    readFileSync(join(ROOT, file), 'utf8'),
  )
}

/** The files a Vitest JSON report names, from the repository root. */
function reportedFiles(reportFile) {
  const { testResults } = JSON.parse(readFileSync(reportFile, 'utf8'))
  return new Set(testResults.map(({ name }) => relative(ROOT, name).split(sep).join('/')))
}

function runPackage(packageName, reportFile, listed) {
  const ran = reportedFiles(resolve(reportFile))
  const files = listed
    .filter((file) => file.startsWith(`${packageName}/`) && ran.has(file))
    .map((file) => file.slice(packageName.length + 1))
  console.log(`${packageName}: ${files.length} files at the deep counts`)
  files.forEach((file) => console.log(`  ${file}`))
  if (files.length === 0) {
    return 0
  }
  const { status, error } = spawnSync('pnpm', ['exec', 'vitest', 'run', ...files], {
    cwd: join(ROOT, packageName),
    env: { ...process.env, TEST_PROFILE: 'deep' },
    stdio: 'inherit',
  })
  if (error) {
    throw error
  }
  return status ?? 1
}

/** Every package is run, even after one that failed. */
function run(pairs) {
  const listed = trackedProfileTests()
  const statuses = []
  for (let index = 0; index < pairs.length; index += 2) {
    statuses.push(runPackage(pairs[index], pairs[index + 1], listed))
  }
  return statuses.find((status) => status !== 0) ?? 0
}

const nameOf = ({ harness, variant }) => `${harness} (${variant})`

/** The harness variants one log has a line for and the other does not. */
function missingHarnesses(usual, deep) {
  const ran = new Set(deep.map(nameOf))
  return [...new Set(usual.map(nameOf))].filter((name) => !ran.has(name))
}

async function compare(usualLog, deepLog) {
  const { parseExecuted } = await import(pathToFileURL(join(ROOT, KIT, 'executed.ts')).href)
  const [usual, deep] = [usualLog, deepLog].map((file) => parseExecuted(readFileSync(file, 'utf8')))
  const missing = missingHarnesses(usual, deep)
  for (const name of missing) {
    console.error(`ran at the usual counts and not at the deep ones: ${name}`)
  }
  // The test kit's own tests also print lines for other profiles.
  const atDeep = new Set(deep.filter(({ profile }) => profile === 'deep').map(nameOf))
  console.log(`${atDeep.size} harness variants ran at the deep counts`)
  return missing.length > 0 ? 1 : 0
}

async function main([command, ...args]) {
  if (command === 'list' && args.length === 0) {
    trackedProfileTests().forEach((file) => console.log(file))
    return 0
  }
  if (command === 'run' && args.length > 0 && args.length % 2 === 0) {
    return run(args)
  }
  if (command === 'compare' && args.length === 2) {
    return compare(...args)
  }
  throw new Error(
    'usage: deep-unit.cjs list | run (<package> <report>)... | compare <usual> <deep>',
  )
}

module.exports = { missingHarnesses, profileTests, trackedProfileTests }

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (status) => {
      process.exitCode = status
    },
    (error) => {
      console.error(error.message)
      process.exitCode = 2
    },
  )
}
