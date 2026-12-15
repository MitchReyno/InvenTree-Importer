#!/usr/bin/env node
'use strict'

// Runs named intake-server test files, each under the runner that owns it, and prints one result
// line per file. Every caller that names test files goes through here, so none of them builds a
// runner's command or reads a runner's output.

const { spawn } = require('node:child_process')
const { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, relative, resolve, sep } = require('node:path')
const { pathToFileURL } = require('node:url')
const { intakeKind } = require('../../tooling/test-placement/intake-kind.cjs')
const nodeProjects = require('../../tooling/test-placement/node-projects.cjs')

const USAGE =
  'usage: run-test-files.cjs [--name-pattern=<regex>] [--concurrency=<n>] [--timeout=<ms>|none] ' +
  '[--no-sweep] [--checkout=<dir>] [--] <file>...'

const PACKAGE = 'intake-server'
const PACKAGE_ROOT = resolve(__dirname, '..')
const LAUNCHER = 'scripts/run-test-files.cjs'
const GUARD = resolve(__dirname, '../../tooling/test-placement/guard.mjs')
// Leaves the logger with no stream, so a test that does not capture its logging writes nothing.
const QUIET_LOGS = resolve(__dirname, '../tests/support/quiet-logs.ts')
const RESULTS_REPORTER = resolve(
  __dirname,
  '../../tooling/test-placement/file-results-reporter.mjs',
)
const SWEEP = 'tests/support/global-setup.ts'

/** A case's deadline unless the caller names another, as in every intake test script. */
const DEFAULT_TIMEOUT_MS = 60_000
/** Functional files start children with real deadlines, so two files at a time. */
const DEFAULT_CONCURRENCY = 2

/** Set for a run with a name filter, where the intake guard gives no whole-file verdict. */
const FILTERED_RUN = 'INTAKE_TEST_CASE_FILTER'
/** Tells a Vitest project's global setup to leave the database sweep out. */
const NO_SWEEP = 'INTAKE_TEST_NO_SWEEP'

const RESULT_LINE =
  /^test-file (pass|fail) (\S+) runner=(\S+) passed=(\d+) failed=(\d+) skipped=(\d+)$/

function positiveInteger(value, option) {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`${option} needs a positive whole number\n${USAGE}`)
  }
  return Number(value)
}

function parseArguments(argv) {
  const options = {
    files: [],
    namePattern: null,
    concurrency: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    sweep: true,
    checkout: null,
  }
  let onlyFiles = false
  for (const argument of argv) {
    if (onlyFiles || !argument.startsWith('--')) {
      options.files.push(argument)
    } else if (argument === '--') {
      onlyFiles = true
    } else if (argument === '--no-sweep') {
      options.sweep = false
    } else if (argument.startsWith('--name-pattern=')) {
      options.namePattern = argument.slice('--name-pattern='.length) || null
    } else if (argument.startsWith('--concurrency=')) {
      options.concurrency = positiveInteger(
        argument.slice('--concurrency='.length),
        '--concurrency',
      )
    } else if (argument === '--timeout=none') {
      options.timeoutMs = null
    } else if (argument.startsWith('--timeout=')) {
      options.timeoutMs = positiveInteger(argument.slice('--timeout='.length), '--timeout')
    } else if (argument.startsWith('--checkout=')) {
      options.checkout = argument.slice('--checkout='.length)
    } else {
      throw new Error(`unknown option ${argument}\n${USAGE}`)
    }
  }
  if (options.files.length === 0) {
    throw new Error(USAGE)
  }
  return options
}

/** The files as paths inside the package, each named once. */
function packageFiles(files, packageRoot) {
  const named = files.map((file) => {
    const inPackage = relative(packageRoot, resolve(packageRoot, file)).split(sep).join('/')
    const stat = statSync(join(packageRoot, inPackage), { throwIfNoEntry: false })
    if (inPackage.startsWith('..') || !stat?.isFile() || !inPackage.endsWith('.test.ts')) {
      throw new Error(`not a test file in ${PACKAGE}: ${file}`)
    }
    return inPackage
  })
  return [...new Set(named)]
}

function runEnvironment(env, options) {
  const environment = { ...env }
  delete environment[FILTERED_RUN]
  if (options.namePattern) {
    environment[FILTERED_RUN] = '1'
  }
  return environment
}

function nodeTestStep(files, serial, sweep, options, tools) {
  const args = [tools.tsxCli(), '--test']
  if (options.timeoutMs !== null) {
    args.push(`--test-timeout=${options.timeoutMs}`)
  }
  args.push('--import', GUARD)
  args.push('--import', QUIET_LOGS)
  args.push('--test-reporter=spec', '--test-reporter-destination=stdout')
  args.push(`--test-reporter=${pathToFileURL(RESULTS_REPORTER).href}`)
  args.push('--test-reporter-destination={results}')
  if (sweep) {
    args.push(`--test-global-setup=${SWEEP}`)
  }
  args.push(`--test-concurrency=${serial ? 1 : (options.concurrency ?? DEFAULT_CONCURRENCY)}`)
  if (options.namePattern) {
    args.push(`--test-name-pattern=${options.namePattern}`)
  }
  return {
    runner: nodeProjects.NODE_TEST,
    reads: 'node:test',
    serial,
    files,
    args: [...args, ...files],
  }
}

function vitestStep(project, files, serial, sweep, options, tools) {
  const args = [tools.vitestCli(), 'run', '--project', project]
  args.push('--reporter=default', '--reporter=json', '--outputFile.json={results}')
  if (options.timeoutMs !== DEFAULT_TIMEOUT_MS) {
    args.push(`--testTimeout=${options.timeoutMs ?? 0}`)
  }
  if (serial) {
    args.push('--no-file-parallelism')
  } else {
    args.push(`--maxWorkers=${options.concurrency ?? DEFAULT_CONCURRENCY}`)
  }
  if (options.namePattern) {
    args.push('--testNamePattern', options.namePattern)
  }
  const env = sweep ? {} : { [NO_SWEEP]: '1' }
  return {
    runner: nodeProjects.VITEST,
    reads: 'vitest',
    serial,
    files,
    args: [...args, ...files],
    env,
  }
}

/** The sweep needs the test database, which a unit or policy file does not. */
function reachesDatabase(file) {
  return !['unit', 'policy'].includes(intakeKind(file))
}

/**
 * The runner invocations for a selection, in the order they run: each owner's parallel files,
 * then each owner's serial files, which change the checkout or measure time and so run alone.
 */
function plan(files, options, { ownership = nodeProjects, tools = TOOLS } = {}) {
  const steps = []
  let sweep = options.sweep
  // The selection is swept once, by the first step with a file that reaches the database.
  const sweptBy = (owned) => {
    const sweeps = sweep && owned.some(reachesDatabase)
    sweep &&= !sweeps
    return sweeps
  }
  for (const serial of [false, true]) {
    const group = files.filter((file) => (intakeKind(file) === 'serial') === serial)
    const builtIn = group.filter(
      (file) => ownership.runnerOf(PACKAGE, file) === nodeProjects.NODE_TEST,
    )
    if (builtIn.length > 0) {
      steps.push(nodeTestStep(builtIn, serial, sweptBy(builtIn), options, tools))
    }
    const projects = new Map()
    for (const file of group.filter((candidate) => !builtIn.includes(candidate))) {
      const project = ownership.projectOf(PACKAGE, file)
      projects.set(project, [...(projects.get(project) ?? []), file])
    }
    for (const [project, owned] of projects) {
      steps.push(vitestStep(project, owned, serial, sweptBy(owned), options, tools))
    }
  }
  return steps
}

/**
 * One built-in runner invocation per file for a checkout that has no launcher, so each summary
 * belongs to one file. The only path whose result is read from runner output.
 */
function legacyPlan(files, options, tools) {
  return files.map((file, index) => {
    const args = [tools.tsxCli(), '--test', '--test-reporter=spec']
    if (options.timeoutMs !== null) {
      args.push(`--test-timeout=${options.timeoutMs}`)
    }
    // Such a checkout may name its files by directory, so their kind is not read: always swept.
    if (options.sweep && index === 0) {
      args.push(`--test-global-setup=${SWEEP}`)
    }
    if (options.namePattern) {
      args.push(`--test-name-pattern=${options.namePattern}`)
    }
    return {
      runner: nodeProjects.NODE_TEST,
      reads: 'spec',
      serial: true,
      files: [file],
      args: [...args, file],
    }
  })
}

function emptyCounts() {
  return { passed: 0, failed: 0, skipped: 0, fileFailed: false }
}

/** Counts per file from the launcher's own node:test reporter. */
function nodeTestCounts(lines) {
  const counts = new Map()
  for (const line of lines.split('\n').filter(Boolean)) {
    const { file, entry, outcome } = JSON.parse(line)
    const count = counts.get(file) ?? emptyCounts()
    counts.set(file, count)
    if (entry === 'file') {
      count.fileFailed ||= outcome === 'fail'
    } else if (outcome === 'skip') {
      count.skipped++
    } else {
      count[outcome === 'pass' ? 'passed' : 'failed']++
    }
  }
  return counts
}

/** Counts per file from Vitest's JSON report. A case a name filter left out reports as skipped. */
function vitestCounts(report, packageRoot) {
  const counts = new Map()
  for (const result of JSON.parse(report).testResults ?? []) {
    const count = emptyCounts()
    count.fileFailed = result.status === 'failed'
    for (const { status } of result.assertionResults ?? []) {
      if (status === 'passed' || status === 'failed') {
        count[status]++
      } else {
        count.skipped++
      }
    }
    counts.set(relative(packageRoot, result.name).split(sep).join('/'), count)
  }
  return counts
}

/** Counts for one file from the built-in runner's spec summary. */
function specCounts(output, file) {
  const total = (label) => Number(new RegExp(`^ℹ ${label} (\\d+)$`, 'm').exec(output)?.[1] ?? 0)
  // No summary means the runner did not finish the file.
  if (!/^ℹ tests \d+$/m.test(output)) {
    return new Map()
  }
  const count = emptyCounts()
  // A file whose cases a name filter all left out is itself reported as one passing test.
  const fileOnly = output.split('\n').some((line) => line.startsWith(`✔ ${file} (`))
  count.passed = total('pass') - (fileOnly ? 1 : 0)
  count.failed = total('fail') + total('cancelled')
  count.skipped = total('skipped') + total('todo')
  return new Map([[file, count]])
}

function stepCounts(step, written, output, packageRoot) {
  if (step.reads === 'spec') {
    return specCounts(output, step.files[0])
  }
  if (written === null) {
    return new Map()
  }
  return step.reads === 'vitest' ? vitestCounts(written, packageRoot) : nodeTestCounts(written)
}

/** Runs one invocation and returns its exit code and each file's counts. */
async function runStep(step, { packageRoot, env, stdout }) {
  const directory = mkdtempSync(join(tmpdir(), 'run-test-files-'))
  const results = join(directory, 'results')
  try {
    const captured = step.reads === 'spec'
    const environment = { ...env, ...step.env }
    if (captured) {
      // The summary is read from this output, so it must carry no colour codes.
      environment.NO_COLOR = '1'
      delete environment.FORCE_COLOR
    }
    const child = spawn(
      process.execPath,
      step.args.map((argument) => argument.replace('{results}', results)),
      {
        cwd: packageRoot,
        env: environment,
        stdio: ['ignore', captured ? 'pipe' : 'inherit', 'inherit'],
      },
    )
    let output = ''
    child.stdout?.on('data', (chunk) => {
      output += String(chunk)
      stdout.write(chunk)
    })
    const code = await new Promise((resolveExit, reject) => {
      child.once('error', reject)
      child.once('close', (exitCode) => resolveExit(exitCode ?? 1))
    })
    const written = existsSync(results) ? readFileSync(results, 'utf8') : null
    return { code, counts: stepCounts(step, written, output, packageRoot) }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Each file's result from one finished invocation. */
function stepResults(step, { code, counts }) {
  const results = step.files.map((file) => {
    // A file the runner reported nothing for is not proved, even when the others passed.
    const reported = counts.has(file)
    const count = counts.get(file) ?? emptyCounts()
    return {
      file,
      runner: step.runner,
      passed: count.passed,
      failed: count.failed,
      skipped: count.skipped,
      reported,
      ok: reported && count.failed === 0 && !count.fileFailed,
    }
  })
  // A runner that failed without naming a file leaves none of its files proved.
  if (code !== 0 && results.every((result) => result.ok)) {
    for (const result of results) {
      result.ok = false
    }
  }
  return results
}

function resultLine({ ok, file, runner, passed, failed, skipped }) {
  const status = ok ? 'pass' : 'fail'
  return `test-file ${status} ${file} runner=${runner} passed=${passed} failed=${failed} skipped=${skipped}`
}

/** The result lines in a launcher's output, for a caller that needs more than the exit code. */
function parseResultLines(output) {
  const results = []
  for (const line of output.split('\n')) {
    const match = RESULT_LINE.exec(line)
    if (match) {
      const [, status, file, runner, passed, failed, skipped] = match
      results.push({
        ok: status === 'pass',
        file,
        runner,
        passed: Number(passed),
        failed: Number(failed),
        skipped: Number(skipped),
      })
    }
  }
  return results
}

/** How a checkout's files are run: here, by its own launcher, or by the built-in runner. */
function checkoutMode(checkout, packageRoot = PACKAGE_ROOT) {
  if (checkout === null) {
    return 'local'
  }
  const otherRoot = join(resolve(checkout), PACKAGE)
  if (existsSync(otherRoot) && realpathSync(otherRoot) === realpathSync(packageRoot)) {
    return 'local'
  }
  return existsSync(join(otherRoot, LAUNCHER)) ? 'delegate' : 'legacy'
}

/** Hands the whole selection to another checkout's launcher, which knows its own files' owners. */
async function delegate(options, argv, env) {
  const otherRoot = join(resolve(options.checkout), PACKAGE)
  const forwarded = argv.filter((argument) => !argument.startsWith('--checkout='))
  const child = spawn(process.execPath, [join(otherRoot, LAUNCHER), ...forwarded], {
    cwd: otherRoot,
    env,
    stdio: 'inherit',
  })
  return new Promise((resolveExit, reject) => {
    child.once('error', reject)
    child.once('close', (exitCode) => resolveExit(exitCode ?? 1))
  })
}

function toolsFor(packageRoot) {
  return {
    tsxCli: () => require.resolve('tsx/cli', { paths: [packageRoot] }),
    // Vitest exports no path to its binary, so it is found beside the package's manifest.
    vitestCli: () => {
      const manifest = require.resolve('vitest/package.json', { paths: [packageRoot] })
      return join(dirname(manifest), require(manifest).bin.vitest)
    },
  }
}

const TOOLS = toolsFor(PACKAGE_ROOT)

/**
 * Runs the selection and prints its result lines. Resolves to the exit code: non-zero when a file
 * failed, or when a name pattern ran no case.
 */
async function runTestFiles(options, dependencies = {}) {
  const {
    packageRoot = PACKAGE_ROOT,
    ownership = nodeProjects,
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    run = runStep,
  } = dependencies
  const mode = dependencies.mode ?? checkoutMode(options.checkout, packageRoot)
  const root = mode === 'legacy' ? join(resolve(options.checkout), PACKAGE) : packageRoot
  const tools = dependencies.tools ?? toolsFor(root)
  const files = packageFiles(options.files, root)
  const steps =
    mode === 'legacy'
      ? legacyPlan(files, options, tools)
      : plan(files, options, { ownership, tools })
  // The legacy command loads no guard, so the filter marker would be read by nothing there.
  const environment = mode === 'legacy' ? { ...env } : runEnvironment(env, options)
  const results = []
  for (const step of steps) {
    const finished = await run(step, { packageRoot: root, env: environment, stdout })
    results.push(...stepResults(step, finished))
  }
  for (const result of results) {
    stdout.write(`${resultLine(result)}\n`)
    if (!result.reported) {
      stderr.write(`test-files: the runner reported no result for ${result.file}\n`)
    }
  }
  const ran = results.reduce((sum, result) => sum + result.passed + result.failed, 0)
  if (options.namePattern && ran === 0) {
    stderr.write('test-files: the name pattern ran no case\n')
    return 1
  }
  return results.every((result) => result.ok) ? 0 : 1
}

async function main(argv) {
  const options = parseArguments(argv)
  if (checkoutMode(options.checkout) === 'delegate') {
    return delegate(options, argv, process.env)
  }
  return runTestFiles(options)
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 2
    },
  )
}

module.exports = {
  FILTERED_RUN,
  TOOLS,
  NO_SWEEP,
  USAGE,
  checkoutMode,
  legacyPlan,
  nodeTestCounts,
  parseArguments,
  parseResultLines,
  plan,
  resultLine,
  runTestFiles,
  specCounts,
  vitestCounts,
}
