'use strict'

// Checks that the frontend's Vitest projects collect every test file exactly once, and nothing
// else. See frontend/TESTING.md, "Projects".
//
// Usage: node tooling/test-placement/vitest-collection.cjs [--write <list.json>]

const { execFileSync } = require('node:child_process')
const { existsSync, readdirSync, writeFileSync } = require('node:fs')
const { join, relative, sep } = require('node:path')

const FRONTEND = join(__dirname, '../../frontend')

const PROJECTS = ['unit', 'unit-dom', 'component', 'feature', 'policy', 'scripts']

// Projects that may collect nothing yet. Task 3 of `test-kinds-and-test-kit` adds the first
// `*.policy.test.ts` files and empties this list.
const DECLARED_EMPTY = new Set(['policy'])

// Directories that hold no tests of the frontend's own: dependencies and Git's state at any
// depth, and build output and coverage at the package root only. Other dot directories are
// searched, so a test moved into one is still counted.
const NEVER_TESTS = new Set(['node_modules', '.git'])
const ROOT_OUTPUT = new Set(['dist', 'coverage'])

function testFiles(directory, pattern, root = true) {
  if (!existsSync(directory)) {
    return []
  }
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const skipped = NEVER_TESTS.has(entry.name) || (root && ROOT_OUTPUT.has(entry.name))
    if (entry.isDirectory() && !skipped) {
      files.push(...testFiles(path, pattern, false))
    } else if (entry.isFile() && pattern.test(entry.name)) {
      files.push(path)
    }
  }
  return files
}

/**
 * Every file in the frontend package named like a test, wherever it sits, so that one no project
 * collects fails the check: a `.spec` rename, another extension or a file outside `src`.
 */
function inventory(frontend = FRONTEND) {
  return testFiles(frontend, /\.(?:test|spec)\.[cm]?[jt]sx?$/)
    .map((file) => relative(frontend, file).split(sep).join('/'))
    .sort()
}

/**
 * Compares the files each project collected with the inventory.
 * `collected` is `vitest list --filesOnly --json` output: `{ file, projectName }` entries.
 */
function compareCollection(
  files,
  collected,
  { projects = PROJECTS, declaredEmpty = DECLARED_EMPTY } = {},
) {
  const problems = []
  const byFile = new Map()
  const byProject = new Map(projects.map((project) => [project, 0]))
  for (const { file, projectName } of collected) {
    byFile.set(file, [...(byFile.get(file) ?? []), projectName])
    byProject.set(projectName, (byProject.get(projectName) ?? 0) + 1)
  }
  for (const file of files) {
    const owners = byFile.get(file) ?? []
    if (owners.length === 0) {
      problems.push(`not collected: ${file}`)
    } else if (owners.length > 1) {
      problems.push(`collected by ${owners.length} projects (${owners.join(', ')}): ${file}`)
    }
  }
  const known = new Set(files)
  for (const file of byFile.keys()) {
    if (!known.has(file)) {
      problems.push(`collected but not a test file: ${file}`)
    }
  }
  for (const [project, count] of byProject) {
    if (!projects.includes(project)) {
      problems.push(`unknown project: ${project}`)
    } else if (count === 0 && !declaredEmpty.has(project)) {
      problems.push(`project collected nothing: ${project}`)
    }
  }
  return { problems, counts: Object.fromEntries(byProject) }
}

function collectedFiles(frontend = FRONTEND) {
  const vitest = join(frontend, 'node_modules/.bin/vitest')
  const output = execFileSync(vitest, ['list', '--filesOnly', '--json'], {
    cwd: frontend,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return JSON.parse(output).map(({ file, projectName }) => ({
    file: relative(frontend, file).split(sep).join('/'),
    projectName,
  }))
}

function main(argv) {
  const collected = collectedFiles()
  const writeIndex = argv.indexOf('--write')
  if (writeIndex >= 0) {
    writeFileSync(argv[writeIndex + 1], JSON.stringify(collected))
  }
  const { problems, counts } = compareCollection(inventory(), collected)
  console.log(`vitest collection: ${JSON.stringify(counts)}`)
  for (const problem of problems) {
    console.error(problem)
  }
  if (problems.length > 0) {
    process.exitCode = 1
  }
}

module.exports = { DECLARED_EMPTY, PROJECTS, compareCollection, inventory }

if (require.main === module) {
  main(process.argv.slice(2))
}
