'use strict'

// Which runner owns each test file of the Node packages. A package's `vitest.config.ts` builds its
// projects from this list, and the placement checks and the named-file launcher read the same
// list, so none of them can disagree about a file's runner.

const { join, matchesGlob } = require('node:path')
const { pathToFileURL } = require('node:url')

const RUNNER = join(__dirname, 'vitest-runner.mjs')
const PLACEMENT_GUARD = join(__dirname, 'vitest-guard.mjs')
const INVENTORY_REPORTER = join(__dirname, 'vitest-inventory-reporter.mjs')
const GUARD_PRELOAD = ['--import', pathToFileURL(join(__dirname, 'install.mjs')).href]

// Relative to the intake server, whose configuration reads it.
const INTAKE_SWEEP = 'tests/support/global-setup.ts'
/** Set by the named-file launcher on a step that must not sweep the test databases. */
const NO_SWEEP = 'INTAKE_TEST_NO_SWEEP'

const TIMEOUT_MS = 60_000
// The deep contract comparison is one case that runs for minutes.
const DEEP_TIMEOUT_MS = 15 * 60_000

const VITEST = 'vitest'
const NODE_TEST = 'node:test'

/** Loaded before each intake-server test file: a test that captures no logging writes none. */
const INTAKE_SETUP = ['tests/support/quiet-logs.ts']

/**
 * Each package's Vitest projects, as globs over package-relative paths. `guarded` projects load
 * the placement guard. A package with no projects runs every file under the built-in runner.
 */
const PROJECTS = {
  'test-kit': [
    { name: 'unit', include: ['tests/unit/local/**/*.test.ts'], guarded: true },
    { name: 'integration', include: ['tests/integration/local/**/*.test.ts'] },
  ],
  'media-decoder': [
    { name: 'unit', include: ['tests/unit/local/**/*.test.ts'], guarded: true },
    { name: 'policy', include: ['tests/policy/local/**/*.test.ts'], guarded: true },
    { name: 'functional', include: ['tests/functional/local/**/*.test.ts'] },
  ],
  contracts: [
    { name: 'unit', include: ['tests/unit/local/**/*.test.ts'], guarded: true },
    { name: 'policy', include: ['tests/policy/local/**/*.test.ts'], guarded: true },
    { name: 'contract', include: ['tests/contract/local/**/!(*.deep).test.ts'] },
    {
      name: 'deep',
      include: ['tests/contract/local/**/*.deep.test.ts'],
      timeoutMs: DEEP_TIMEOUT_MS,
      // The top optimising tier costs this comparison more than it saves: half as long again.
      nodeFlags: ['--max-opt=1'],
    },
    { name: 'integration', include: ['tests/integration/local/**/*.test.ts'] },
  ],
  // By suffix, in `src` and `tests` alike.
  'intake-server': [
    {
      name: 'unit',
      include: [
        'src/**/!(*.policy|*.integration|*.functional|*.functional.serial).test.ts',
        'tests/**/!(*.policy|*.integration|*.functional|*.functional.serial).test.ts',
      ],
      guarded: true,
      setupFiles: INTAKE_SETUP,
    },
    {
      name: 'policy',
      include: ['src/**/*.policy.test.ts', 'tests/**/*.policy.test.ts'],
      guarded: true,
      setupFiles: INTAKE_SETUP,
    },
    {
      name: 'integration',
      include: ['src/**/*.integration.test.ts', 'tests/**/*.integration.test.ts'],
      guarded: true,
      setupFiles: INTAKE_SETUP,
      globalSetup: [INTAKE_SWEEP],
    },
    {
      name: 'functional',
      include: ['src/**/*.functional.test.ts', 'tests/**/*.functional.test.ts'],
      guarded: true,
      setupFiles: INTAKE_SETUP,
      globalSetup: [INTAKE_SWEEP],
    },
    {
      // These change the checkout or measure time, so their script runs them one at a time.
      name: 'functional-serial',
      include: ['src/**/*.functional.serial.test.ts', 'tests/**/*.functional.serial.test.ts'],
      guarded: true,
      setupFiles: INTAKE_SETUP,
      globalSetup: [INTAKE_SWEEP],
    },
  ],
}

/**
 * Files inside a project's globs that stay on the built-in runner. The intake server's are the
 * tests `tests/placement.json` marks `vm-mounted`: they also run inside app images, which carry
 * no Vitest. The test kit's is the test of `ownedResources` under that runner, which those use.
 */
const KEPT_ON_NODE_TEST = {
  'test-kit': ['tests/unit/local/owned.test.ts'],
  'intake-server': [
    'tests/agents/session-worker.functional.test.ts',
    'tests/agents/shared-vm-admission.functional.test.ts',
    'tests/agents/shared-vm-cancellation.functional.test.ts',
    'tests/agents/shared-vm-capacity.functional.test.ts',
    'tests/agents/shared-vm-gate-cancel.functional.test.ts',
    'tests/agents/shared-vm-greeting-cancel.functional.test.ts',
    'tests/agents/shared-vm-raw-output-vm.functional.test.ts',
    'tests/agents/shared-vm-tools.functional.test.ts',
    'tests/agents/shared-vm.functional.test.ts',
  ],
}

/** Packages whose every case sits inside a `describe`, which the runner checks as a file loads. */
const ONE_SUITE = new Set(['intake-server'])

function projectsOf(packageName) {
  const projects = PROJECTS[packageName]
  if (!projects) {
    throw new Error(`no test projects are listed for package ${packageName}`)
  }
  return projects
}

function keptOnNodeTest(packageName) {
  return KEPT_ON_NODE_TEST[packageName] ?? []
}

/** The Vitest project that collects a package-relative file, or null. */
function projectOf(packageName, file) {
  if (keptOnNodeTest(packageName).includes(file)) {
    return null
  }
  const owner = projectsOf(packageName).find((project) =>
    project.include.some((glob) => matchesGlob(file, glob)),
  )
  return owner?.name ?? null
}

/** The runner that owns a package-relative test file: `vitest` or `node:test`. */
function runnerOf(packageName, file) {
  return projectOf(packageName, file) === null ? NODE_TEST : VITEST
}

/** One `test.projects` entry for a Node package: a forked process per file, with the shared runner. */
function projectConfig({
  name,
  include,
  exclude = [],
  guarded = false,
  env = {},
  timeoutMs = TIMEOUT_MS,
  nodeFlags = [],
  globalSetup = [],
  setupFiles = [],
}) {
  return {
    extends: true,
    test: {
      name,
      include,
      exclude,
      environment: 'node',
      // These tests change the working directory and signal handlers, and start children.
      pool: 'forks',
      testTimeout: timeoutMs,
      hookTimeout: timeoutMs,
      runner: RUNNER,
      env: { TEST_RUNNER_NODE_PACKAGE: '1', ...env },
      setupFiles: [...(guarded ? [PLACEMENT_GUARD] : []), ...setupFiles],
      globalSetup,
      execArgv: [...nodeFlags, ...(guarded ? GUARD_PRELOAD : [])],
    },
  }
}

/**
 * The `test.projects` entries of a package's Vitest configuration. `projects` stands in for the
 * listed ones in a test of a package that has none yet.
 */
function vitestProjects(packageName, projects = projectsOf(packageName), processEnv = process.env) {
  const exclude = keptOnNodeTest(packageName)
  const env = ONE_SUITE.has(packageName) ? { TEST_RUNNER_ONE_SUITE: '1' } : {}
  const sweep = processEnv[NO_SWEEP] ? { globalSetup: [] } : {}
  return projects.map((project) => projectConfig({ ...project, ...sweep, exclude, env }))
}

/**
 * The reporters of a package's run. CI asks for the JSON report the speed budgets read through
 * `TEST_VITEST_JSON`, for the case list through `TEST_INVENTORY`, which the reporter reads, and
 * for the JUnit file a tier baseline keeps through `TEST_VITEST_JUNIT`.
 */
function reporting(env = process.env) {
  const reporters = ['default']
  const outputFile = {}
  if (env.TEST_VITEST_JSON) {
    reporters.push('json')
    outputFile.json = env.TEST_VITEST_JSON
  }
  if (env.TEST_VITEST_JUNIT) {
    reporters.push('junit')
    outputFile.junit = env.TEST_VITEST_JUNIT
  }
  if (env.TEST_INVENTORY) {
    reporters.push(INVENTORY_REPORTER)
  }
  return { reporters, outputFile }
}

module.exports = {
  KEPT_ON_NODE_TEST,
  NODE_TEST,
  NO_SWEEP,
  PROJECTS,
  VITEST,
  keptOnNodeTest,
  projectConfig,
  projectOf,
  projectsOf,
  reporting,
  runnerOf,
  vitestProjects,
}
