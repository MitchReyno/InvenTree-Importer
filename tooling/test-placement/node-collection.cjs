'use strict'

// Checks that each Node package's test scripts run every test file once, under the runner that
// owns it (node-projects.cjs), at every entry point: the packages' own scripts, the root scripts
// that call them and the scripts CI names. See TESTING.md, "Placement is checked".
//
// Usage: node tooling/test-placement/node-collection.cjs [--write <list.json>]

const { execFileSync } = require('node:child_process')
const { existsSync, globSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join, relative, sep } = require('node:path')

const { NODE_TEST, PROJECTS, VITEST, keptOnNodeTest, projectOf } = require('./node-projects.cjs')

const ROOT = join(__dirname, '../..')

const TEST_LIKE = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const NEVER_TESTS = new Set(['node_modules', '.git', 'dist', 'coverage'])

/**
 * Each package's test scripts. The `complete` scripts together run every test file of the package
 * exactly once; a `partial` script runs some of them, each at most once.
 */
const PACKAGES = [
  { name: 'test-kit', complete: ['test'], partial: ['test:unit'] },
  { name: 'media-decoder', complete: ['test'], partial: ['test:unit', 'test:policy'] },
  { name: 'contracts', complete: ['test', 'test:deep'], partial: ['test:unit', 'test:policy'] },
  {
    name: 'intake-server',
    complete: ['test:unit', 'test:policy', 'test:pg', 'test:process'],
    partial: [
      'test',
      'test:integration',
      'test:functional',
      'test:process:parallel',
      'test:process:serial',
    ],
  },
]

/** Root scripts that run the packages' tests. Each may reach a file at most once. */
const ROOT_SCRIPTS = [
  'test:intake',
  'test:intake:unit',
  'test:intake:policy',
  'test:intake:integration',
  'test:intake:functional',
  'test:intake:pg',
  'test:intake:process',
]

function testFiles(directory, root = directory) {
  if (!existsSync(directory)) {
    return []
  }
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory() && !NEVER_TESTS.has(entry.name)) {
      files.push(...testFiles(path, root))
    } else if (entry.isFile() && TEST_LIKE.test(entry.name)) {
      files.push(relative(root, path).split(sep).join('/'))
    }
  }
  return files.sort()
}

function matching(directory, globs, exclude = []) {
  return globSync(globs, { cwd: directory, exclude })
    .map((file) => file.split(sep).join('/'))
    .filter((file) => TEST_LIKE.test(file))
}

function manifestScripts(directory) {
  return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).scripts ?? {}
}

/** A command's words, without the arguments a script adds only when a variable is set. */
function words(command) {
  return command
    .replace(/\$\{[A-Z_]+:\+[^}]*\}/g, ' ')
    .replace(/\$\{[A-Z_]+:-([^}]*)\}/g, '$1')
    .trim()
    .split(/\s+/)
}

function quotedGlobs(tokens) {
  return tokens.flatMap((token) => {
    const quoted = /^['"]/.test(token)
    const path = token.replace(/^['"]|['"]$/g, '')
    if (!(path.startsWith('tests/') || path.startsWith('src/')) || !TEST_LIKE.test(path)) {
      return []
    }
    // Unquoted, the shell expands it first, and its `**` matches one level, like `*`.
    return [quoted ? path : path.replaceAll('**', '*')]
  })
}

/**
 * The runs a package script makes, in order: `{ package, runner, project, file }` for every file
 * each runner command is given, following `pnpm run` into the scripts it names. A command that is
 * none of these is returned in `unknown`.
 */
function scriptRuns(context, packageName, scriptName, seen = []) {
  const pkg = context.packages.get(packageName)
  const script = pkg?.scripts[scriptName]
  if (script === undefined) {
    return { runs: [], unknown: [`${packageName} has no script ${scriptName}`] }
  }
  if (seen.includes(`${packageName} ${scriptName}`)) {
    return { runs: [], unknown: [`${packageName} ${scriptName} calls itself`] }
  }
  const path = [...seen, `${packageName} ${scriptName}`]
  const runs = []
  const unknown = []
  for (const command of script.split('&&')) {
    const tokens = words(command)
    const nested = nestedScript(tokens, packageName)
    if (nested) {
      const inner = scriptRuns(context, nested.package, nested.script, path)
      runs.push(...inner.runs)
      unknown.push(...inner.unknown)
    } else if (tokens[0] === 'vitest' && tokens[1] === 'run') {
      runs.push(...vitestRuns(pkg, tokens))
    } else if (tokens.includes('--test') && ['tsx', 'node'].includes(tokens[0])) {
      for (const file of matching(pkg.directory, quotedGlobs(tokens))) {
        runs.push({ package: packageName, runner: NODE_TEST, project: null, file })
      }
    } else {
      unknown.push(
        `${packageName} ${scriptName} runs a command this check cannot follow: ${command.trim()}`,
      )
    }
  }
  return { runs, unknown }
}

function nestedScript(tokens, packageName) {
  if (tokens[0] !== 'pnpm') {
    return null
  }
  if (tokens[1] === 'run') {
    return { package: packageName, script: tokens[2] }
  }
  const filtered = /^@invimport\/(.+)$/.exec(tokens[2] ?? '')
  if (tokens[1] === '--filter' && filtered) {
    return { package: filtered[1], script: tokens[3] === 'run' ? tokens[4] : tokens[3] }
  }
  return null
}

function vitestRuns(pkg, tokens) {
  const named = tokens.flatMap((token, index) => (token === '--project' ? [tokens[index + 1]] : []))
  const runs = []
  for (const project of pkg.projects) {
    if (named.length > 0 && !named.includes(project.name)) {
      continue
    }
    for (const file of matching(pkg.directory, project.include, pkg.kept)) {
      runs.push({ package: pkg.name, runner: VITEST, project: project.name, file })
    }
  }
  return runs
}

function repeated(runs) {
  const counts = new Map()
  for (const { package: name, file } of runs) {
    const key = `${name}/${file}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].filter(([, count]) => count > 1).map(([key]) => key)
}

function loadPackages(packages, root) {
  return new Map(
    packages.map((pkg) => {
      const directory = pkg.directory ?? join(root, pkg.name)
      return [
        pkg.name,
        {
          ...pkg,
          directory,
          scripts: manifestScripts(directory),
          projects: PROJECTS[pkg.name] ?? [],
          kept: keptOnNodeTest(pkg.name),
          files: testFiles(directory),
        },
      ]
    }),
  )
}

function ownerOf(pkg, file) {
  const project = pkg.projects.length > 0 ? projectOf(pkg.name, file) : null
  return { runner: project === null ? NODE_TEST : VITEST, project }
}

/**
 * Every problem in how the scripts run the packages' test files, and the list of every file with
 * its owner. `workflowText` is the text of the CI workflows, searched for the scripts they call.
 */
function checkCollection({
  packages = PACKAGES,
  root = ROOT,
  rootScripts = ROOT_SCRIPTS,
  workflowText = '',
} = {}) {
  const context = { packages: loadPackages(packages, root) }
  const problems = []
  const collection = []

  function checkRuns(label, { runs, unknown }) {
    problems.push(...unknown)
    for (const file of repeated(runs)) {
      problems.push(`${label} runs a file more than once: ${file}`)
    }
    for (const run of runs) {
      const owner = ownerOf(context.packages.get(run.package), run.file)
      if (owner.runner !== run.runner) {
        problems.push(
          `${label} runs ${run.package}/${run.file} under ${run.runner}; ${owner.runner} owns it`,
        )
      }
    }
  }

  for (const pkg of context.packages.values()) {
    for (const file of pkg.files) {
      collection.push({ package: pkg.name, file, ...ownerOf(pkg, file) })
    }
    const complete = []
    for (const script of [...pkg.complete, ...pkg.partial]) {
      const expanded = scriptRuns(context, pkg.name, script)
      checkRuns(`${pkg.name} ${script}`, expanded)
      if (pkg.complete.includes(script)) {
        complete.push(...expanded.runs)
      }
    }
    for (const file of repeated(complete)) {
      problems.push(`${pkg.name}: more than one of ${pkg.complete.join(', ')} runs ${file}`)
    }
    const run = new Set(complete.map(({ file }) => file))
    for (const file of pkg.files.filter((file) => !run.has(file))) {
      problems.push(`${pkg.name}: none of ${pkg.complete.join(', ')} runs ${file}`)
    }
    for (const file of [...run].filter((file) => !pkg.files.includes(file))) {
      problems.push(`${pkg.name}: a script runs ${file}, which is not named like a test`)
    }
  }

  const rootManifest = existsSync(join(root, 'package.json')) ? manifestScripts(root) : {}
  context.packages.set('', { name: '', directory: root, scripts: rootManifest, projects: [] })
  for (const script of rootScripts.filter((name) => name in rootManifest)) {
    checkRuns(`root ${script}`, scriptRuns(context, '', script))
  }
  context.packages.delete('')

  // A script CI calls must be one this check follows, or its files are checked nowhere.
  const called = /pnpm --filter @invimport\/([a-z-]+) (test[\w:]*)/g
  for (const [, name, script] of workflowText.matchAll(called)) {
    const pkg = context.packages.get(name)
    if (pkg && ![...pkg.complete, ...pkg.partial].includes(script)) {
      problems.push(`a workflow calls ${name} ${script}, which this check does not follow`)
    }
  }
  return { problems: [...new Set(problems)], collection }
}

/** What Vitest itself collects for a package, as `{ file, project }`, to hold the globs to. */
function vitestCollected(directory) {
  const output = execFileSync(
    join(ROOT, 'node_modules/.bin/vitest'),
    ['list', '--filesOnly', '--json'],
    { cwd: directory, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
  return JSON.parse(output).map(({ file, projectName }) => ({
    file: relative(directory, file).split(sep).join('/'),
    project: projectName,
  }))
}

/** Differences between the files the list gives Vitest and those Vitest collects. */
function compareWithVitest(packageName, collection, collected) {
  const key = ({ file, project }) => `${project} ${file}`
  const listed = collection
    .filter((entry) => entry.package === packageName && entry.runner === VITEST)
    .map(key)
  const actual = collected.map(key)
  return [
    ...listed
      .filter((entry) => !actual.includes(entry))
      .map((entry) => `${packageName}: Vitest does not collect ${entry}`),
    ...actual
      .filter((entry) => !listed.includes(entry))
      .map((entry) => `${packageName}: Vitest collects ${entry}, which the list does not give it`),
    ...repeated(collected.map(({ file }) => ({ package: packageName, file }))).map(
      (file) => `${packageName}: more than one Vitest project collects ${file}`,
    ),
  ]
}

function workflows(root) {
  const directory = join(root, '.github/workflows')
  return readdirSync(directory)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => readFileSync(join(directory, name), 'utf8'))
    .join('\n')
}

function main(argv) {
  const { problems, collection } = checkCollection({ workflowText: workflows(ROOT) })
  for (const { name } of PACKAGES.filter(({ name }) => PROJECTS[name].length > 0)) {
    problems.push(...compareWithVitest(name, collection, vitestCollected(join(ROOT, name))))
  }
  const writeIndex = argv.indexOf('--write')
  if (writeIndex >= 0) {
    writeFileSync(argv[writeIndex + 1], JSON.stringify(collection))
  }
  const counts = {}
  for (const { package: name, runner } of collection) {
    counts[name] ??= {}
    counts[name][runner] = (counts[name][runner] ?? 0) + 1
  }
  console.log(`node collection: ${JSON.stringify(counts)}`)
  for (const problem of problems) {
    console.error(problem)
  }
  if (problems.length > 0) {
    process.exitCode = 1
  }
}

module.exports = { PACKAGES, ROOT_SCRIPTS, checkCollection, compareWithVitest, scriptRuns }

if (require.main === module) {
  main(process.argv.slice(2))
}
