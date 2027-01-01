'use strict'

// Checks that each Node package's test scripts run every test file once, under the runner that
// owns it (node-projects.cjs), at every entry point: the packages' own scripts, the root scripts
// that call them and the scripts CI names. See TESTING.md, "Placement is checked".
//
// Usage: node tooling/test-placement/node-collection.cjs [--write <list.json>]

const { execFileSync } = require('node:child_process')
const { existsSync, globSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join, relative, sep } = require('node:path')

const {
  NODE_TEST,
  NO_SWEEP,
  PROJECTS,
  VITEST,
  keptOnNodeTest,
  projectOf,
} = require('./node-projects.cjs')

const ROOT = join(__dirname, '../..')

const TEST_LIKE = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const NEVER_TESTS = new Set(['node_modules', '.git', 'dist', 'coverage'])

/**
 * Each package, with the scripts that together run every one of its test files exactly once.
 * Every other script named `test` or `test:…` runs some of them, each at most once.
 */
const PACKAGES = [
  { name: 'test-kit', complete: ['test'] },
  { name: 'media-decoder', complete: ['test'] },
  { name: 'contracts', complete: ['test', 'test:deep'] },
  { name: 'intake-server', complete: ['test:unit', 'test:policy', 'test:pg', 'test:functional'] },
]

const TEST_SCRIPT = /^test(?::|$)/

/** Root scripts documented as running every package's tests. */
const ROOT_AGGREGATES = ['test', 'test:all', 'test:intake']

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

function split(text) {
  return text.trim().split(/\s+/).filter(Boolean)
}

/**
 * A command's words. `conditional` holds the words a script adds only when a variable is set
 * (`${VAR:+…}`), which may report or shard a run and may not choose its files otherwise.
 */
function words(command) {
  const conditional = []
  const always = command
    .replace(/\$\{[A-Z_]+:\+([^}]*)\}/g, (_, added) => {
      conditional.push(...split(added))
      return ' '
    })
    .replace(/\$\{[A-Z_]+:-([^}]*)\}/g, '$1')
  const tokens = split(always)
  // The one assignment a script may make: it leaves the database sweep out and chooses no file.
  if (tokens[0] === `${NO_SWEEP}=1`) {
    tokens.shift()
  }
  return { tokens, conditional }
}

// Every argument a runner command may carry. Anything else might change which files run, so the
// command is refused instead of read as running them all.
const NODE_TEST_FLAGS = [
  /^--test$/,
  /^--test-timeout=\d+$/,
  /^--test-reporter=\S+$/,
  /^--test-reporter-destination=\S+$/,
  /^--test-concurrency=\d+$/,
]
const NODE_TEST_CONDITIONAL_FLAGS = [/^--test-reporter=\S+$/, /^--test-reporter-destination=\S+$/]
// None changes which files a run finds: one is the exit code of a run that finds none, the
// others how many files run at a time.
const VITEST_FLAGS = [/^--passWithNoTests$/, /^--maxWorkers=\d+$/, /^--no-file-parallelism$/]

const VITEST_CONDITIONAL_FLAGS = [
  /^--coverage$/,
  /^--coverage\.reportsDirectory=\S+$/,
  /^--shard=\$[A-Z_]+$/,
]

function unread(tokens, allowed) {
  return tokens.filter((token) => !allowed.some((flag) => flag.test(token)))
}

/** The Vitest projects a `vitest run` command names (none: every project), and what it cannot read. */
function vitestCommand({ tokens, conditional }, projects) {
  const named = []
  const refused = unread(conditional, VITEST_CONDITIONAL_FLAGS)
  for (let index = 2; index < tokens.length; index++) {
    if (tokens[index] !== '--project') {
      refused.push(...unread([tokens[index]], VITEST_FLAGS))
      continue
    }
    const project = tokens[++index]
    if (projects.some(({ name }) => name === project)) {
      named.push(project)
    } else {
      refused.push(`--project ${project}`)
    }
  }
  return { named, refused }
}

/** The file globs a built-in runner command is given, and what it cannot read. */
function nodeTestCommand({ tokens, conditional }) {
  const globs = []
  const refused = unread(conditional, NODE_TEST_CONDITIONAL_FLAGS)
  for (let index = 1; index < tokens.length; index++) {
    const token = tokens[index]
    const path = token.replace(/^['"]|['"]$/g, '')
    if (token === '--import' && index + 1 < tokens.length) {
      index++
    } else if (/^(?:src|tests)\//.test(path) && TEST_LIKE.test(path)) {
      // Unquoted, the shell expands it first, and its `**` matches one level, like `*`.
      globs.push(path === token ? path.replaceAll('**', '*') : path)
    } else if (unread([token], NODE_TEST_FLAGS).length > 0) {
      refused.push(token)
    }
  }
  return { globs, refused }
}

function isVitestRun(tokens) {
  return tokens[0] === 'vitest' && tokens[1] === 'run'
}

const DURATION_SHARD = 'scripts/run-duration-shard.cjs'
const DURATION_SHARD_PROJECTS = new Set(['integration', 'functional'])

/**
 * The intake shard runner. It runs one Vitest project: every file when no shard is set, and one
 * duration shard when `INTAKE_TEST_SHARD` is set. The check reads the script as the whole project.
 */
function durationShardProject({ tokens, conditional }) {
  if (tokens[0] !== 'node' || tokens[1] !== DURATION_SHARD) {
    return null
  }
  if (conditional.length > 0 || tokens.length !== 3 || !DURATION_SHARD_PROJECTS.has(tokens[2])) {
    return { refused: tokens.slice(2).join(' ') || DURATION_SHARD }
  }
  return { project: tokens[2] }
}

function isNodeTest(tokens) {
  return ['tsx', 'node'].includes(tokens[0]) && tokens.includes('--test')
}

/**
 * The runs a package script makes, in order: `{ package, runner, project, file }` for every file
 * each runner command is given, following `pnpm run` into the scripts it names. A command, or an
 * argument, that is none of these is returned in `unknown`.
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
  const refuse = (refused) => {
    for (const argument of refused) {
      unknown.push(
        `${packageName} ${scriptName} has an argument this check cannot read: ${argument}`,
      )
    }
  }
  for (const command of script.split('&&')) {
    const parsed = words(command)
    const { tokens } = parsed
    if (tokens[0] === 'pnpm' && tokens[1] === 'run' && tokens.length === 3) {
      const inner = scriptRuns(context, packageName, tokens[2], path)
      runs.push(...inner.runs)
      unknown.push(...inner.unknown)
      // pnpm hands a word added here to the script it calls.
      refuse(parsed.conditional)
    } else if (isVitestRun(tokens)) {
      const { named, refused } = vitestCommand(parsed, pkg.projects)
      refuse(refused)
      for (const project of pkg.projects) {
        if (named.length > 0 && !named.includes(project.name)) {
          continue
        }
        for (const file of matching(pkg.directory, project.include, pkg.kept)) {
          runs.push({ package: packageName, runner: VITEST, project: project.name, file })
        }
      }
    } else if (durationShardProject(parsed) !== null) {
      const read = durationShardProject(parsed)
      if (read.refused) {
        refuse([read.refused])
      } else {
        const project = pkg.projects.find((candidate) => candidate.name === read.project)
        if (!project) {
          refuse([read.project])
        } else {
          for (const file of matching(pkg.directory, project.include, pkg.kept)) {
            runs.push({ package: packageName, runner: VITEST, project: project.name, file })
          }
        }
      }
    } else if (isNodeTest(tokens)) {
      const { globs, refused } = nodeTestCommand(parsed)
      refuse(refused)
      for (const file of matching(pkg.directory, globs)) {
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

/** The package script a `pnpm --filter @invimport/<package> [run] <script>` command calls. */
function filteredScript(tokens) {
  const filtered = /^['"]?@invimport\/([^'"]+)['"]?$/.exec(tokens[2] ?? '')
  if (tokens[0] !== 'pnpm' || tokens[1] !== '--filter' || !filtered) {
    return null
  }
  const at = tokens[3] === 'run' ? 4 : 3
  return { package: filtered[1], script: tokens[at], forwarded: tokens.slice(at + 1) }
}

/**
 * The runs a root script makes in the packages, following the root and package test scripts it
 * calls. Its other commands are not test runs of these packages, unless one starts a runner on
 * their files itself, which is refused.
 */
function rootRuns(context, scriptName, seen = []) {
  const script = context.rootScripts[scriptName]
  if (script === undefined || seen.includes(scriptName)) {
    return { runs: [], unknown: [] }
  }
  const runs = []
  const unknown = []
  const follow = (inner) => {
    runs.push(...inner.runs)
    unknown.push(...inner.unknown)
  }
  // pnpm hands anything after a script's name to that script's last command, so a call that
  // reaches a package's tests may carry nothing else, set or conditional.
  const followCall = (called, inner, forwarded) => {
    follow(inner)
    if (inner.runs.length > 0) {
      for (const argument of forwarded) {
        unknown.push(
          `root ${scriptName} passes ${called} an argument this check cannot read: ${argument}`,
        )
      }
    }
  }
  for (const command of script.split('&&')) {
    const { tokens, conditional } = words(command)
    const filtered = filteredScript(tokens)
    if (filtered) {
      if (!context.packages.has(filtered.package)) {
        continue
      }
      if (TEST_SCRIPT.test(filtered.script ?? '')) {
        followCall(
          `${filtered.package} ${filtered.script}`,
          scriptRuns(context, filtered.package, filtered.script),
          [...filtered.forwarded, ...conditional],
        )
      } else if (tokens.includes('vitest') || tokens.includes('--test')) {
        unknown.push(`root ${scriptName} starts a runner in ${filtered.package}: ${command.trim()}`)
      }
    } else if (tokens[0] === 'pnpm') {
      const at = tokens[1] === 'run' ? 2 : 1
      followCall(tokens[at], rootRuns(context, tokens[at], [...seen, scriptName]), [
        ...tokens.slice(at + 1),
        ...conditional,
      ])
    } else if (
      (isVitestRun(tokens) || isNodeTest(tokens)) &&
      [...context.packages.keys()].some((name) => command.includes(`${name}/`))
    ) {
      unknown.push(`root ${scriptName} starts a runner on a package's files: ${command.trim()}`)
    }
  }
  return { runs, unknown }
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
      const scripts = manifestScripts(directory)
      return [
        pkg.name,
        {
          ...pkg,
          directory,
          scripts,
          partial: Object.keys(scripts).filter(
            (name) => TEST_SCRIPT.test(name) && !pkg.complete.includes(name),
          ),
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

// TODO(#1069): a braced workflow script variable is skipped.
const WORKFLOW_CALL =
  /pnpm --filter ['"]?@invimport\/([a-z-]+)['"]? (?:run )?("?\$[A-Za-z_]+"?|[\w:-]+)([^\n]*)/g
const MATRIX_ENTRY = /script: '([^']+)'(?:, shard: '([^']*)')?/g
// A case deadline changes how long a case may run, not which files run. pnpm hands an argument
// to a script's last command, so it is read only where the script is one Vitest run.
const CASE_DEADLINE = /^\s+--testTimeout=\d+(?=\s|$)/
// One shard of the run's files, from the job's matrix. The coverage table's test checks that the
// matrix holds every shard.
const MATRIX_SHARD = /^\s+--shard=\$SHARD(?=["\s]|$)/
const ONE_VITEST_RUN = /^vitest run\b(?!.*(?:&&|\|\||;))/

/** Whether the text after a call closes a quote that the text before it, on its line, left open. */
function closesQuote(after, before) {
  const quote = /^\s*(["'])/.exec(after)?.[1]
  return quote !== undefined && before.split(quote).length % 2 === 0
}

/**
 * Problems in how one workflow calls the packages' test scripts. A script named through a
 * variable is one of the file's matrix `script:` values, and a script's shards must be every
 * shard of one count, or part of its files would run nowhere.
 */
function workflowProblems(context, { name, text }) {
  const problems = []
  const matrix = [...text.matchAll(MATRIX_ENTRY)].map(([, script, shard]) => ({ script, shard }))
  for (const call of text.matchAll(WORKFLOW_CALL)) {
    const [, packageName, called, rest] = call
    const before = text.slice(text.lastIndexOf('\n', call.index) + 1, call.index)
    const pkg = context.packages.get(packageName)
    if (!pkg) {
      continue
    }
    const variable = called.includes('$')
    const scripts = variable ? [...new Set(matrix.map(({ script }) => script))] : [called]
    if (variable && scripts.length === 0) {
      problems.push(`${name} calls a ${packageName} script through ${called} with no matrix script`)
    }
    for (const script of scripts.filter((candidate) => TEST_SCRIPT.test(candidate))) {
      if (!(script in pkg.scripts)) {
        problems.push(`${name} calls ${packageName} ${script}, which the package does not have`)
      }
      const read = ONE_VITEST_RUN.test(pkg.scripts[script] ?? '')
        ? rest.replace(CASE_DEADLINE, '').replace(MATRIX_SHARD, '')
        : rest
      // The line may go on with the shell's own words, or close the quoted command the call is in.
      if (!/^\s*(?:$|\d?>|[|;&])/.test(read) && !closesQuote(read, before)) {
        problems.push(
          `${name} passes ${packageName} ${script} an argument this check cannot read:${rest}`,
        )
      }
    }
  }
  const shards = new Map()
  for (const { script, shard } of matrix.filter((entry) => entry.shard)) {
    shards.set(script, [...(shards.get(script) ?? []), shard])
  }
  for (const [script, listed] of shards) {
    const total = Number(listed[0].split('/')[1])
    const expected = Array.from({ length: total }, (_, index) => `${index + 1}/${total}`)
    if (listed.slice().sort().join() !== expected.join()) {
      problems.push(
        `${name} runs ${script} in shards ${listed.join(', ')}, not every shard of ${total}`,
      )
    }
  }
  return problems
}

/**
 * Every problem in how the scripts run the packages' test files, and the list of every file with
 * its owner. `workflows` holds each CI workflow's name and text.
 */
function checkCollection({ packages = PACKAGES, root = ROOT, workflows = [] } = {}) {
  const context = {
    packages: loadPackages(packages, root),
    rootScripts: existsSync(join(root, 'package.json')) ? manifestScripts(root) : {},
  }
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

  for (const script of Object.keys(context.rootScripts)) {
    const expanded = rootRuns(context, script)
    checkRuns(`root ${script}`, expanded)
    if (ROOT_AGGREGATES.includes(script)) {
      const reached = new Set(expanded.runs.map((run) => run.package))
      for (const name of [...context.packages.keys()].filter((name) => !reached.has(name))) {
        problems.push(`root ${script} runs no test of ${name}`)
      }
    }
  }
  for (const workflow of workflows) {
    problems.push(...workflowProblems(context, workflow))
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
    .map((name) => ({ name, text: readFileSync(join(directory, name), 'utf8') }))
}

function main(argv) {
  // A shard job keeps the list beside its case list, for the rollup to hold the shards to. The
  // packages job is where the check itself runs.
  const listIndex = argv.indexOf('--list')
  if (listIndex >= 0) {
    writeFileSync(argv[listIndex + 1], JSON.stringify(checkCollection().collection))
    return
  }
  const { problems, collection } = checkCollection({ workflows: workflows(ROOT) })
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

module.exports = {
  PACKAGES,
  checkCollection,
  compareWithVitest,
  durationShardProject,
  isVitestRun,
  scriptRuns,
  vitestCommand,
  words,
  workflows,
}

if (require.main === module) {
  main(process.argv.slice(2))
}
