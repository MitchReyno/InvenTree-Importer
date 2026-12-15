import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '../..')
const intake = join(root, 'intake-server')
const script = join(intake, 'scripts/run-test-files.cjs')
const launcher = require(script)
const nodeProjects = require('../test-placement/node-projects.cjs')

const UNIT = 'src/a/one.test.ts'
const INTEGRATION = 'src/a/two.integration.test.ts'
const FUNCTIONAL = 'tests/a/three.functional.test.ts'
const SERIAL = 'tests/a/four.functional.serial.test.ts'
const OTHER_SERIAL = 'src/a/five.functional.serial.test.ts'

const tools = { tsxCli: () => 'TSX', vitestCli: () => 'VITEST' }
const builtIn = { runnerOf: () => 'node:test', projectOf: () => null }

/** Ownership as a later conversion leaves it: the named kinds on Vitest, the rest built-in. */
function converted(...kinds) {
  const project = (file) => {
    const name = [
      ['.functional.serial.test.ts', 'functional-serial'],
      ['.functional.test.ts', 'functional'],
      ['.integration.test.ts', 'integration'],
      ['.test.ts', 'unit'],
    ].find(([suffix]) => file.endsWith(suffix))[1]
    return kinds.includes(name) ? name : null
  }
  return {
    projectOf: (_package, file) => project(file),
    runnerOf: (_package, file) => (project(file) ? 'vitest' : 'node:test'),
  }
}

function options(overrides = {}) {
  return { ...launcher.parseArguments(['x.test.ts']), ...overrides }
}

function planned(files, overrides, ownership = builtIn) {
  return launcher.plan(files, options(overrides), { ownership, tools })
}

test('each intake kind has its Vitest project, and a mounted file stays on the built-in runner', () => {
  assert.equal(nodeProjects.projectOf('intake-server', UNIT), 'unit')
  assert.equal(nodeProjects.projectOf('intake-server', 'tests/a/audit.policy.test.ts'), 'policy')
  assert.equal(nodeProjects.projectOf('intake-server', INTEGRATION), 'integration')
  assert.equal(nodeProjects.projectOf('intake-server', FUNCTIONAL), 'functional')
  assert.equal(nodeProjects.projectOf('intake-server', SERIAL), 'functional-serial')
  const mounted = nodeProjects.keptOnNodeTest('intake-server')
  assert.equal(mounted.length, 9)
  for (const file of mounted) {
    assert.equal(nodeProjects.runnerOf('intake-server', file), 'node:test')
  }
})

test('arguments: files, a name pattern, concurrency, the timeout and the sweep', () => {
  assert.deepEqual(launcher.parseArguments(['a.test.ts']), {
    files: ['a.test.ts'],
    namePattern: null,
    concurrency: null,
    timeoutMs: 60_000,
    sweep: true,
    checkout: null,
  })
  assert.deepEqual(
    launcher.parseArguments([
      '--name-pattern=^(?:.+ )?one case$',
      '--concurrency=1',
      '--timeout=none',
      '--no-sweep',
      '--checkout=../other',
      '--',
      'a.test.ts',
      '--b.test.ts',
    ]),
    {
      files: ['a.test.ts', '--b.test.ts'],
      namePattern: '^(?:.+ )?one case$',
      concurrency: 1,
      timeoutMs: null,
      sweep: false,
      checkout: '../other',
    },
  )
  assert.equal(launcher.parseArguments(['--timeout=120000', 'a.test.ts']).timeoutMs, 120_000)
  assert.equal(launcher.parseArguments(['--name-pattern=', 'a.test.ts']).namePattern, null)
  for (const refused of [
    [],
    ['--no-sweep'],
    ['--test-only', 'a.test.ts'],
    ['--concurrency=0', 'a'],
  ]) {
    assert.throws(() => launcher.parseArguments(refused), /usage: run-test-files\.cjs/)
  }
})

test('built-in files run in one invocation, serial files after it and one at a time', () => {
  const steps = planned([SERIAL, FUNCTIONAL, INTEGRATION, OTHER_SERIAL])
  assert.deepEqual(
    steps.map((step) => [step.runner, step.serial, step.files]),
    [
      ['node:test', false, [FUNCTIONAL, INTEGRATION]],
      ['node:test', true, [SERIAL, OTHER_SERIAL]],
    ],
  )
  const [parallel, serial] = steps.map((step) => step.args)
  assert.deepEqual(parallel.slice(0, 3), ['TSX', '--test', '--test-timeout=60000'])
  assert.equal(parallel[3], '--import')
  assert.equal(parallel[4], join(root, 'tooling/test-placement/guard.mjs'))
  assert.ok(parallel.includes('--test-concurrency=2'))
  assert.ok(serial.includes('--test-concurrency=1'))
  assert.deepEqual(parallel.slice(-2), [FUNCTIONAL, INTEGRATION])
  assert.deepEqual(serial.slice(-2), [SERIAL, OTHER_SERIAL])
  assert.ok(!parallel.some((argument) => argument.startsWith('--test-name-pattern')))
})

test('the caller chooses concurrency and the timeout, and serial files still run alone', () => {
  const [parallel, serial] = planned([INTEGRATION, SERIAL], { concurrency: 4, timeoutMs: null })
  assert.ok(parallel.args.includes('--test-concurrency=4'))
  assert.ok(serial.args.includes('--test-concurrency=1'))
  for (const step of [parallel, serial]) {
    assert.ok(!step.args.some((argument) => argument.startsWith('--test-timeout')))
  }
})

test('the sweep runs once, with the first files that reach the database, and not at all when turned off', () => {
  const sweeps = (steps) =>
    steps.map((step) => step.args.includes('--test-global-setup=tests/support/global-setup.ts'))
  assert.deepEqual(sweeps(planned([INTEGRATION, SERIAL])), [true, false])
  assert.deepEqual(sweeps(planned([SERIAL])), [true])
  // A unit or policy file needs no database, so a selection of them sweeps nothing.
  assert.deepEqual(sweeps(planned([UNIT])), [false])
  assert.deepEqual(sweeps(planned([UNIT, SERIAL])), [false, true])
  assert.deepEqual(sweeps(planned([INTEGRATION, SERIAL], { sweep: false })), [false, false])
})

test('a mixed selection runs each file once under its owner, serial files last', () => {
  const files = [SERIAL, UNIT, INTEGRATION, FUNCTIONAL, OTHER_SERIAL]
  const steps = planned(files, {}, converted('unit', 'integration', 'functional-serial'))
  assert.deepEqual(
    steps.map((step) => [step.runner, step.serial, step.files]),
    [
      ['node:test', false, [FUNCTIONAL]],
      ['vitest', false, [UNIT]],
      ['vitest', false, [INTEGRATION]],
      ['vitest', true, [SERIAL, OTHER_SERIAL]],
    ],
  )
  assert.deepEqual(steps.flatMap((step) => step.files).sort(), [...files].sort())
  assert.deepEqual(steps[1].args, [
    'VITEST',
    'run',
    '--project',
    'unit',
    '--reporter=default',
    '--reporter=json',
    '--outputFile.json={results}',
    '--maxWorkers=2',
    UNIT,
  ])
  // The built-in step swept, so no later step does.
  assert.ok(steps[0].args.some((argument) => argument.startsWith('--test-global-setup=')))
  for (const step of steps.slice(1)) {
    assert.deepEqual(step.env, { [launcher.NO_SWEEP]: '1' }, step.files.join())
  }
  assert.ok(steps[3].args.includes('--no-file-parallelism'))
  assert.deepEqual(steps[3].args.slice(1, 4), ['run', '--project', 'functional-serial'])
})

test('a Vitest invocation takes the filter, the concurrency, the timeout and the sweep choice', () => {
  const [step] = planned(
    [INTEGRATION],
    { namePattern: 'one case', concurrency: 3, timeoutMs: null, sweep: false },
    converted('integration'),
  )
  assert.deepEqual(step.args.slice(7), [
    '--testTimeout=0',
    '--maxWorkers=3',
    '--testNamePattern',
    'one case',
    INTEGRATION,
  ])
  assert.deepEqual(step.env, { [launcher.NO_SWEEP]: '1' })
  assert.deepEqual(planned([INTEGRATION], {}, converted('integration'))[0].env, {})
})

test('Vitest files are swept once, by the first project that reaches the database', () => {
  const steps = planned(
    [UNIT, INTEGRATION, FUNCTIONAL],
    {},
    converted('unit', 'integration', 'functional'),
  )
  assert.deepEqual(
    steps.map((step) => [step.files, step.env]),
    [
      [[UNIT], { [launcher.NO_SWEEP]: '1' }],
      [[INTEGRATION], {}],
      [[FUNCTIONAL], { [launcher.NO_SWEEP]: '1' }],
    ],
  )
  assert.ok(steps.every((step) => step.args.includes('--maxWorkers=2')))
})

test('with the real owners, a serial-only selection is swept once and a mounted file runs built-in', () => {
  const real = (files, overrides) => planned(files, overrides, nodeProjects)
  const [mounted] = nodeProjects.keptOnNodeTest('intake-server')
  const shape = (steps) =>
    steps.map((step) => [step.runner, step.serial, step.files, step.env ?? 'built-in'])

  // The first serial step sweeps: nothing ran before it to do so.
  assert.deepEqual(shape(real([SERIAL, OTHER_SERIAL])), [
    ['vitest', true, [SERIAL, OTHER_SERIAL], {}],
  ])
  assert.ok(real([SERIAL])[0].args.includes('--no-file-parallelism'))
  assert.deepEqual(real([SERIAL], { sweep: false })[0].env, { [launcher.NO_SWEEP]: '1' })

  const steps = real([SERIAL, mounted, FUNCTIONAL, INTEGRATION])
  assert.deepEqual(shape(steps), [
    ['node:test', false, [mounted], 'built-in'],
    ['vitest', false, [FUNCTIONAL], { [launcher.NO_SWEEP]: '1' }],
    ['vitest', false, [INTEGRATION], { [launcher.NO_SWEEP]: '1' }],
    ['vitest', true, [SERIAL], { [launcher.NO_SWEEP]: '1' }],
  ])
  assert.deepEqual(steps[1].args.slice(1, 4), ['run', '--project', 'functional'])
  // The mounted step swept for the whole selection.
  assert.ok(steps[0].args.includes('--test-global-setup=tests/support/global-setup.ts'))
})

test('a name pattern reaches the built-in runner', () => {
  const [step] = planned([FUNCTIONAL], { namePattern: '^(?:.+ )?one case$' })
  assert.ok(step.args.includes('--test-name-pattern=^(?:.+ )?one case$'))
})

test('a checkout without a launcher gets the built-in runner, one file at a time', () => {
  const steps = launcher.legacyPlan(
    [FUNCTIONAL, SERIAL],
    options({ namePattern: 'one case', timeoutMs: null }),
    tools,
  )
  assert.deepEqual(
    steps.map((step) => step.args),
    [
      [
        'TSX',
        '--test',
        '--test-reporter=spec',
        '--test-global-setup=tests/support/global-setup.ts',
        '--test-name-pattern=one case',
        FUNCTIONAL,
      ],
      ['TSX', '--test', '--test-reporter=spec', '--test-name-pattern=one case', SERIAL],
    ],
  )
  // An older checkout names its files by directory, so the first file sweeps whatever its name.
  const [first, second] = launcher.legacyPlan(
    ['tests/pg/media-executor.test.ts', FUNCTIONAL],
    options({}),
    tools,
  )
  assert.ok(first.args.includes('--test-global-setup=tests/support/global-setup.ts'))
  assert.ok(!second.args.some((argument) => argument.startsWith('--test-global-setup')))
})

test('result lines round-trip and other output is ignored', () => {
  const results = [
    { ok: true, file: UNIT, runner: 'vitest', passed: 3, failed: 0, skipped: 1 },
    { ok: false, file: SERIAL, runner: 'node:test', passed: 0, failed: 2, skipped: 0 },
  ]
  const lines = results.map(launcher.resultLine)
  assert.deepEqual(lines, [
    `test-file pass ${UNIT} runner=vitest passed=3 failed=0 skipped=1`,
    `test-file fail ${SERIAL} runner=node:test passed=0 failed=2 skipped=0`,
  ])
  const output = ['✔ a case (1ms)', lines[0], 'ℹ pass 1', lines[1], ' test-file pass x'].join('\n')
  assert.deepEqual(launcher.parseResultLines(output), results)
})

test("Vitest's report gives each file's counts, and a filtered-out case is not a run case", () => {
  const report = JSON.stringify({
    testResults: [
      {
        name: join(intake, UNIT),
        status: 'passed',
        assertionResults: [{ status: 'passed' }, { status: 'skipped' }, { status: 'pending' }],
      },
      { name: join(intake, INTEGRATION), status: 'failed', assertionResults: [] },
    ],
  })
  assert.deepEqual(Object.fromEntries(launcher.vitestCounts(report, intake)), {
    [UNIT]: { passed: 1, failed: 0, skipped: 2, fileFailed: false },
    [INTEGRATION]: { passed: 0, failed: 0, skipped: 0, fileFailed: true },
  })
})

test("the built-in runner's summary is read without counting a file left with no case", () => {
  const summary = (pass) =>
    `ℹ tests ${pass}\nℹ pass ${pass}\nℹ fail 0\nℹ cancelled 0\nℹ skipped 2\n`
  assert.deepEqual(launcher.specCounts(`  ✔ one (1ms)\n${summary(1)}`, UNIT).get(UNIT), {
    passed: 1,
    failed: 0,
    skipped: 2,
    fileFailed: false,
  })
  assert.equal(launcher.specCounts(`✔ ${UNIT} (40ms)\n${summary(1)}`, UNIT).get(UNIT).passed, 0)
  // Output with no summary is a run that did not finish the file.
  assert.equal(launcher.specCounts('  ✔ one (1ms)\n', UNIT).has(UNIT), false)
})

function stubbedRun(outcomes) {
  const ran = []
  const run = async (step) => {
    ran.push(step)
    return outcomes(step)
  }
  return { ran, run }
}

function capture() {
  let text = ''
  return {
    write: (chunk) => {
      text += chunk
    },
    text: () => text,
  }
}

async function launched(files, overrides, outcomes, ownership = builtIn) {
  const stub = stubbedRun(outcomes)
  const stdout = capture()
  const stderr = capture()
  const code = await launcher.runTestFiles(options({ files, ...overrides }), {
    packageRoot: intake,
    mode: 'local',
    ownership,
    tools,
    env: { KEPT: 'yes', [launcher.FILTERED_RUN]: 'stale' },
    stdout,
    stderr,
    run: stub.run,
  })
  return { code, lines: stdout.text().trim().split('\n'), stderr: stderr.text(), ...stub }
}

const existing = ['src/config.test.ts', 'tests/dev/tooling.functional.test.ts']
const count = (passed, failed = 0, fileFailed = false) => ({
  passed,
  failed,
  skipped: 0,
  fileFailed,
})

test('one result line per file, and a failed file fails the run', async () => {
  const result = await launched(existing, {}, () => ({
    code: 1,
    counts: new Map([
      [existing[0], count(4)],
      [existing[1], count(2, 1)],
    ]),
  }))
  assert.equal(result.code, 1)
  assert.deepEqual(result.lines, [
    `test-file pass ${existing[0]} runner=node:test passed=4 failed=0 skipped=0`,
    `test-file fail ${existing[1]} runner=node:test passed=2 failed=1 skipped=0`,
  ])
})

test('a file the runner failed outside any case fails, and so does a runner that names none', async () => {
  const whole = await launched(existing, {}, () => ({
    code: 1,
    counts: new Map([
      [existing[0], count(1)],
      [existing[1], count(2, 0, true)],
    ]),
  }))
  assert.deepEqual(
    whole.lines.map((line) => line.split(' ')[1]),
    ['pass', 'fail'],
  )
  const unnamed = await launched(existing, {}, () => ({ code: 1, counts: new Map() }))
  assert.equal(unnamed.code, 1)
  assert.deepEqual(
    unnamed.lines.map((line) => line.split(' ')[1]),
    ['fail', 'fail'],
  )
})

test('each file is named to its runner once, however often the caller names it', async () => {
  const result = await launched(
    [existing[0], `./${existing[0]}`, `src/../${existing[1]}`],
    {},
    () => ({ code: 0, counts: new Map(existing.map((file) => [file, count(1)])) }),
  )
  assert.equal(result.code, 0)
  assert.deepEqual(
    result.ran.flatMap((step) => step.files),
    existing,
  )
})

test('a file the runner reported nothing for fails, though the runner and the others passed', async () => {
  const result = await launched(existing, {}, () => ({
    code: 0,
    counts: new Map([[existing[0], count(3)]]),
  }))
  assert.equal(result.code, 1)
  assert.deepEqual(
    result.lines.map((line) => line.split(' ')[1]),
    ['pass', 'fail'],
  )
  assert.equal(result.stderr, `test-files: the runner reported no result for ${existing[1]}\n`)
})

test('a file outside the package, missing, a directory or not a test is refused before anything runs', async () => {
  for (const file of ['../package.json', 'src/missing.test.ts', 'src/header', 'src/config.ts']) {
    await assert.rejects(
      launched([file], {}, () => assert.fail('nothing should run')),
      /not a test file in intake-server/,
    )
  }
})

test('only a run with a name pattern is marked filtered for the guard', async () => {
  const outcome = () => ({ code: 0, counts: new Map([[existing[0], count(1)]]) })
  const environments = []
  const run = async (step, context) => {
    environments.push(context.env)
    return outcome(step)
  }
  for (const namePattern of [null, 'one case']) {
    await launcher.runTestFiles(options({ files: [existing[0]], namePattern }), {
      packageRoot: intake,
      mode: 'local',
      ownership: builtIn,
      tools,
      env: { KEPT: 'yes', [launcher.FILTERED_RUN]: 'stale' },
      stdout: capture(),
      stderr: capture(),
      run,
    })
  }
  assert.deepEqual(environments, [{ KEPT: 'yes' }, { KEPT: 'yes', [launcher.FILTERED_RUN]: '1' }])
})

test('a name pattern that ran no case fails, though every file passed', async () => {
  // A file a filter leaves with no case is still reported, with no case counted.
  const none = await launched(existing, { namePattern: 'no such case' }, () => ({
    code: 0,
    counts: new Map(existing.map((file) => [file, count(0)])),
  }))
  assert.equal(none.code, 1)
  assert.match(none.stderr, /the name pattern ran no case/)
  assert.deepEqual(
    none.lines.map((line) => line.split(' ')[1]),
    ['pass', 'pass'],
  )
  const one = await launched(existing, { namePattern: 'one case' }, () => ({
    code: 0,
    counts: new Map([
      [existing[0], count(0)],
      [existing[1], count(1)],
    ]),
  }))
  assert.equal(one.code, 0)
  assert.equal(one.stderr, '')
})

// A stand-in checkout whose files the real runner and the real guard run.
function checkout(t, files) {
  const directory = mkdtempSync(join(tmpdir(), 'run-test-files-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const all = {
    'package.json': JSON.stringify({ name: '@invimport/intake-server', type: 'module' }),
    'tests/support/global-setup.ts':
      "import fs from 'node:fs'\nexport function globalSetup(){fs.writeFileSync(process.env.SWEPT,'')}\n",
    ...files,
  }
  for (const [path, source] of Object.entries(all)) {
    const file = join(directory, 'intake-server', path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }
  // The checkout's own installed runner, as a real second checkout has.
  symlinkSync(join(intake, 'node_modules'), join(directory, 'intake-server/node_modules'))
  return directory
}

const header = `import { describe, test } from 'node:test'
import cp from 'node:child_process'
const child = () => cp.execFileSync(process.execPath, ['-e', ''])
`
const quiet = `${header}describe('quiet', () => { test('starts nothing', () => {}) })\n`
const mixed = `${header}describe('mixed', () => {
  test('starts a child', () => { child() })
  test('starts nothing', () => {})
})\n`
const spawning = `${header}describe('spawning', () => { test('starts a child', () => { child() }) })\n`

async function real(t, files, argv, mode = 'local') {
  const directory = checkout(t, files)
  const swept = join(directory, 'swept')
  const stdout = capture()
  const stderr = capture()
  // Forced colour, which the launcher must turn off where it reads the runner's summary.
  const env = { ...process.env, SWEPT: swept, FORCE_COLOR: '1' }
  delete env.NODE_TEST_CONTEXT
  const code = await launcher.runTestFiles(
    launcher.parseArguments([...argv, ...(mode === 'legacy' ? [`--checkout=${directory}`] : [])]),
    // The fixture checkout has no Vitest, so every file in it runs under the built-in runner.
    {
      packageRoot: join(directory, 'intake-server'),
      mode,
      env,
      stdout,
      stderr,
      ownership: builtIn,
    },
  )
  const results = launcher.parseResultLines(stdout.text())
  return { code, results, stderr: stderr.text(), swept: existsSync(swept) }
}

const QUIET = 'tests/a/quiet.functional.test.ts'
const MIXED = 'src/a/mixed.functional.test.ts'
const INTEGRATION_CHILD = 'src/a/child.integration.test.ts'
const selects = (name) => `--name-pattern=^(?:.+ )?${name}$`

test('whole files: the functional verdict stands, and the sweep runs unless turned off', async (t) => {
  const files = { [QUIET]: quiet, [MIXED]: mixed }
  const swept = await real(t, files, [QUIET, MIXED])
  assert.equal(swept.code, 1)
  assert.deepEqual(swept.results, [
    { ok: false, file: QUIET, runner: 'node:test', passed: 1, failed: 0, skipped: 0 },
    { ok: true, file: MIXED, runner: 'node:test', passed: 2, failed: 0, skipped: 0 },
  ])
  assert.equal(swept.swept, true)
  const unswept = await real(t, files, ['--no-sweep', MIXED])
  assert.equal(unswept.code, 0)
  assert.equal(unswept.swept, false)
})

test('a filtered case that starts no process passes, with the capability checks kept', async (t) => {
  const files = { [QUIET]: quiet, [MIXED]: mixed, [INTEGRATION_CHILD]: spawning }
  const nothing = await real(t, files, [selects('starts nothing'), '--no-sweep', QUIET, MIXED])
  assert.equal(nothing.code, 0, nothing.stderr)
  assert.deepEqual(
    nothing.results.map(({ ok, passed }) => [ok, passed]),
    [
      [true, 1],
      [true, 1],
    ],
  )
  const refused = await real(t, files, [selects('starts a child'), '--no-sweep', INTEGRATION_CHILD])
  assert.equal(refused.code, 1)
  assert.equal(refused.results[0].ok, false)
})

test('a file whose only suite is skipped passes with no case counted', async (t) => {
  const file = 'src/a/skipped.integration.test.ts'
  const source = `import { describe, test } from 'node:test'
describe.skip('needs a service', () => { test('never runs', () => {}) })\n`
  const { code, results, stderr } = await real(t, { [file]: source }, ['--no-sweep', file])
  assert.equal(code, 0, stderr)
  assert.deepEqual(
    results.map(({ ok, passed, failed }) => ({ ok, passed, failed })),
    [{ ok: true, passed: 0, failed: 0 }],
  )
})

test('a filter matching nothing fails', async (t) => {
  const none = await real(t, { [MIXED]: mixed }, [selects('no such case'), '--no-sweep', MIXED])
  assert.equal(none.code, 1)
  assert.match(none.stderr, /the name pattern ran no case/)
  assert.deepEqual(
    none.results.map(({ ok, passed, failed }) => [ok, passed, failed]),
    [[true, 0, 0]],
  )
})

test('a checkout without a launcher is driven by the built-in runner and its summary read', async (t) => {
  const files = { [QUIET]: quiet, [MIXED]: mixed }
  const one = await real(t, files, [selects('starts nothing'), '--timeout=none', MIXED], 'legacy')
  assert.equal(one.code, 0, one.stderr)
  assert.deepEqual(one.results, [
    { ok: true, file: MIXED, runner: 'node:test', passed: 1, failed: 0, skipped: 0 },
  ])
  assert.equal(one.swept, true)
  const none = await real(t, files, [selects('no such case'), '--no-sweep', MIXED], 'legacy')
  assert.equal(none.code, 1)
  assert.equal(none.results[0].passed, 0)
  assert.equal(none.swept, false)
})

test('the command line finds a checkout without a launcher and reports through its exit code', (t) => {
  const directory = checkout(t, { [MIXED]: mixed })
  assert.equal(launcher.checkoutMode(directory), 'legacy')
  assert.equal(launcher.checkoutMode(root), 'local')
  assert.equal(launcher.checkoutMode(null), 'local')
  const env = { ...process.env, SWEPT: join(directory, 'swept') }
  delete env.NODE_TEST_CONTEXT
  const run = (...argv) =>
    spawnSync(process.execPath, [script, `--checkout=${directory}`, '--no-sweep', ...argv], {
      encoding: 'utf8',
      env,
      timeout: 60_000,
    })
  const passed = run(selects('starts a child'), MIXED)
  assert.equal(passed.status, 0, passed.stdout + passed.stderr)
  assert.equal(launcher.parseResultLines(passed.stdout)[0].passed, 1)
  assert.equal(run(selects('no such case'), MIXED).status, 1)
  const refused = run('src/a/absent.functional.test.ts')
  assert.equal(refused.status, 2)
  assert.match(refused.stderr, /not a test file in intake-server/)
})

test('a checkout with its own launcher is handed the selection', (t) => {
  const record =
    "require('node:fs').writeFileSync(process.env.HANDED, JSON.stringify(process.argv.slice(2)))"
  const directory = checkout(t, {
    'scripts/run-test-files.cjs': `${record}\nprocess.exitCode = 7\n`,
  })
  writeFileSync(join(directory, 'intake-server/package.json'), '{}')
  assert.equal(launcher.checkoutMode(directory), 'delegate')
  const handed = join(directory, 'handed')
  const result = spawnSync(
    process.execPath,
    [script, '--name-pattern=one case', `--checkout=${directory}`, '--no-sweep', MIXED],
    { encoding: 'utf8', env: { ...process.env, HANDED: handed } },
  )
  assert.equal(result.status, 7, result.stderr)
  assert.deepEqual(JSON.parse(readFileSync(handed, 'utf8')), [
    '--name-pattern=one case',
    '--no-sweep',
    MIXED,
  ])
})

test("both runners' programs resolve from the package", () => {
  for (const cli of [launcher.TOOLS.tsxCli(), launcher.TOOLS.vitestCli()]) {
    assert.ok(existsSync(cli), cli)
  }
  const run = spawnSync(process.execPath, [launcher.TOOLS.vitestCli(), '--version'], {
    encoding: 'utf8',
  })
  assert.match(run.stdout, /^vitest\/\d/)
})
