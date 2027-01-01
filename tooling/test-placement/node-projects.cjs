'use strict'

// Which runner owns each test file of the Node packages. A package's `vitest.config.ts` builds its
// projects from this list, and the placement checks and the named-file launcher read the same
// list, so none of them can disagree about a file's runner.

const { join, matchesGlob } = require('node:path')
const { pathToFileURL } = require('node:url')

const { NAMED_SUFFIXES } = require('./test-kind.cjs')

const RUNNER = join(__dirname, 'vitest-runner.mjs')
const PLACEMENT_GUARD = join(__dirname, 'vitest-guard.mjs')
const INVENTORY_REPORTER = join(__dirname, 'vitest-inventory-reporter.mjs')
const GUARD_PRELOAD = ['--import', pathToFileURL(join(__dirname, 'install.mjs')).href]

// Relative to the intake server, whose configuration reads it.
const INTAKE_SWEEP = 'tests/support/global-setup.ts'
/** Set by the named-file launcher on a step that must not sweep the test databases. */
const NO_SWEEP = 'INTAKE_TEST_NO_SWEEP'

// Only stops a hung case or hook; the frontend's and e2e's configurations use the same limit.
const TIMEOUT_MS = 120_000
// A seeded case does ten times its ci work in the `deep` profile, and the file-heavy ones outrun two
// minutes on a slow disk.
const DEEP_PROFILE_TIMEOUT_MS = 300_000
// One contract's case can run for minutes in the `deep` profile.
const DEEP_TIMEOUT_MS = 18 * 60_000

const VITEST = 'vitest'
const NODE_TEST = 'node:test'

/** Loaded before each intake-server test file: a test that captures no logging writes none. */
const INTAKE_SETUP = ['tests/support/quiet-logs.ts']

/** A project's files: those under `src` or `tests` whose name ends in one of the suffixes. */
function suffixed(...suffixes) {
  return ['src', 'tests'].flatMap((root) =>
    suffixes.map((suffix) => `${root}/**/*.${suffix}.test.ts`),
  )
}

/**
 * A unit project's files: the test files that name no kind. A file whose kind its package lacks is
 * then in no project, and the placement check reports it.
 */
function plain() {
  const named = NAMED_SUFFIXES.map((suffix) => `*.${suffix}`).join('|')
  return ['src', 'tests'].map((root) => `${root}/**/!(${named}).test.ts`)
}

/**
 * Each package's Vitest projects, as globs over package-relative paths: a file names its kind in
 * its suffix, in `src` and `tests` alike. `guarded` projects load the placement guard.
 */
const PROJECTS = {
  'test-kit': [
    { name: 'unit', include: plain(), guarded: true },
    { name: 'integration', include: suffixed('integration') },
  ],
  'media-decoder': [
    { name: 'unit', include: plain(), guarded: true },
    { name: 'policy', include: suffixed('policy'), guarded: true },
    { name: 'functional', include: suffixed('functional') },
  ],
  contracts: [
    { name: 'unit', include: plain(), guarded: true },
    { name: 'policy', include: suffixed('policy'), guarded: true },
    { name: 'contract', include: suffixed('contract') },
    {
      name: 'deep',
      include: suffixed('deep'),
      timeoutMs: DEEP_TIMEOUT_MS,
      // The top optimising tier costs this comparison more than it saves: half as long again.
      nodeFlags: ['--max-opt=1'],
    },
    { name: 'integration', include: suffixed('integration') },
  ],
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
  'test-kit': ['src/owned.test.ts'],
  'intake-server': [
    'tests/agents/shared-vm-admission.functional.test.ts',
    'tests/agents/shared-vm-ask-resume.functional.test.ts',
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
 * The `test.projects` entries of a package's Vitest configuration. A test passes `projects` to
 * stand in for the listed ones.
 */
function vitestProjects(packageName, projects = projectsOf(packageName), processEnv = process.env) {
  const exclude = keptOnNodeTest(packageName)
  const env = ONE_SUITE.has(packageName) ? { TEST_RUNNER_ONE_SUITE: '1' } : {}
  const sweep = processEnv[NO_SWEEP] ? { globalSetup: [] } : {}
  const deadline = processEnv.TEST_PROFILE === 'deep' ? { timeoutMs: DEEP_PROFILE_TIMEOUT_MS } : {}
  return projects.map((project) =>
    projectConfig({ ...deadline, ...project, ...sweep, exclude, env }),
  )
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
  NODE_TEST,
  NO_SWEEP,
  PROJECTS,
  VITEST,
  keptOnNodeTest,
  projectOf,
  reporting,
  runnerOf,
  vitestProjects,
}
