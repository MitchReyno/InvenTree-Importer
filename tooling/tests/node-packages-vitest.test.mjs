// The shared Vitest runner and placement guard in the Node packages: probe files run through each
// package's projects in a stand-in directory, and through an intake-shaped project for the intake
// policy.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const {
  PROJECTS,
  keptOnNodeTest,
  projectOf,
  reporting,
  runnerOf,
  vitestProjects,
} = require('../test-placement/node-projects.cjs')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const vitest = join(root, 'node_modules/.bin/vitest')

function runVitest(cwd, args, extraEnv = {}) {
  const reportDirectory = mkdtempSync(join(tmpdir(), 'node-vitest-report-'))
  const reportFile = join(reportDirectory, 'report.json')
  // CI asks for colour, which would put escape codes inside the messages read here.
  const env = { ...process.env, NO_COLOR: '1', ...extraEnv }
  delete env.FORCE_COLOR
  delete env.NODE_TEST_CONTEXT
  try {
    const run = spawnSync(
      vitest,
      ['run', '--reporter=json', `--outputFile.json=${reportFile}`, ...args],
      { cwd, env, encoding: 'utf8', timeout: 120_000 },
    )
    const report = JSON.parse(readFileSync(reportFile, 'utf8'))
    const messages = report.testResults.flatMap((result) => [
      result.message ?? '',
      ...result.assertionResults.flatMap((assertion) => assertion.failureMessages),
    ])
    return {
      status: run.status,
      report,
      output: `${run.stdout}\n${run.stderr}\n${messages.join('\n')}`,
    }
  } finally {
    rmSync(reportDirectory, { recursive: true, force: true })
  }
}

/**
 * Runs files in a stand-in for a package: a directory of that name inside the repository, where
 * a probe can resolve `vitest`, with a configuration the callback builds from the ownership list.
 * The real package directories take no probe, so a check reading them in parallel sees none.
 */
function runInStandIn(packageName, files, configuration, args = [], env = {}) {
  mkdirSync(join(root, '.temp'), { recursive: true })
  const directory = mkdtempSync(join(root, '.temp/package-probe-'))
  const packageDirectory = join(directory, packageName)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(packageDirectory, name)), { recursive: true })
    writeFileSync(join(packageDirectory, name), text)
  }
  const projects = JSON.stringify(join(root, 'tooling/test-placement/node-projects.cjs'))
  writeFileSync(
    join(packageDirectory, 'vitest.config.mjs'),
    `import projects from ${projects}\n${configuration}\n`,
  )
  try {
    return runVitest(packageDirectory, args, env)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Runs a probe file through one of a package's own projects, as the ownership list defines it. */
function runProbe(packageName, project, source) {
  // A file names its kind in its suffix, and a unit file names none.
  const suffix = project === 'unit' ? '' : `.${project}`
  return runInStandIn(
    packageName,
    { [`src/probe${suffix}.test.ts`]: source },
    `export default { test: { projects: projects.vitestProjects(${JSON.stringify(packageName)}) } }`,
    ['--project', project],
  )
}

/** Runs a probe as `intake-server/src/probe<suffix>`, so the guard gives it the intake policy. */
function runIntakeProbe(source, { suffix = '.test.ts', env = {}, files = {}, options = {} } = {}) {
  return runInStandIn(
    'intake-server',
    { [`src/probe${suffix}`]: source, ...files },
    `const [project] = projects.vitestProjects('intake-server', [
  { name: 'probe', include: ['src/**/*.test.ts'], guarded: true },
])
Object.assign(project.test.env, ${JSON.stringify(env)})
Object.assign(project.test, ${JSON.stringify(options)})
export default { test: { projects: [project] } }`,
  )
}

const SWALLOWED_WRITE = `
import { test } from 'vitest'
import { writeFileSync } from 'node:fs'

test('swallows a blocked write', () => {
  try {
    writeFileSync('/tmp/placement-probe-should-not-exist', 'x')
  } catch {
    // swallowed on purpose
  }
})
`

test('every listed file has one runner, and a kept file is not a project file', () => {
  assert.equal(runnerOf('test-kit', 'src/profile.test.ts'), 'vitest')
  assert.equal(projectOf('test-kit', 'src/profile.test.ts'), 'unit')
  assert.equal(projectOf('test-kit', 'src/io.integration.test.ts'), 'integration')
  assert.equal(runnerOf('test-kit', 'src/owned.test.ts'), 'node:test')
  assert.equal(projectOf('test-kit', 'src/owned.test.ts'), null)
  assert.equal(projectOf('test-kit', 'src/owned.integration.test.ts'), 'integration')
  assert.equal(projectOf('media-decoder', 'src/logo-match.policy.test.ts'), 'policy')
  assert.equal(projectOf('media-decoder', 'src/logo-match.test.ts'), 'unit')
  assert.equal(projectOf('media-decoder', 'src/decoder-main.functional.test.ts'), 'functional')
  assert.equal(projectOf('contracts', 'src/schema.contract.test.ts'), 'contract')
  assert.equal(projectOf('contracts', 'src/area/all.deep.test.ts'), 'deep')
  assert.equal(projectOf('contracts', 'src/testing/builders.test.ts'), 'unit')
  assert.equal(projectOf('contracts', 'src/client.integration.test.ts'), 'integration')
  assert.equal(projectOf('contracts', 'tests/generate/policies.contract.test.ts'), 'contract')
  // A suffix the package has no kind for is in no project, so it cannot run as a unit test.
  assert.equal(projectOf('contracts', 'src/x.functional.serial.test.ts'), null)
  // `serial` alone names nothing, so the file is a unit test to the projects and to the check.
  assert.equal(projectOf('test-kit', 'src/x.serial.test.ts'), 'unit')
  assert.equal(projectOf('contracts', 'src/x.functional.test.ts'), null)
  assert.equal(projectOf('test-kit', 'src/x.policy.test.ts'), null)
  assert.equal(projectOf('media-decoder', 'src/x.deep.test.ts'), null)
  assert.equal(projectOf('intake-server', 'src/batches/batches.test.ts'), 'unit')
  assert.equal(projectOf('intake-server', 'src/db/table-ownership.policy.test.ts'), 'policy')
  assert.equal(projectOf('intake-server', 'src/header/routes.integration.test.ts'), 'integration')
  assert.equal(projectOf('intake-server', 'tests/app/world.integration.test.ts'), 'integration')
  for (const directory of ['src/header', 'tests/app']) {
    assert.equal(projectOf('intake-server', `${directory}/x.functional.test.ts`), 'functional')
    assert.equal(
      projectOf('intake-server', `${directory}/x.functional.serial.test.ts`),
      'functional-serial',
    )
  }
  for (const name of ['test-kit', 'intake-server']) {
    for (const kept of keptOnNodeTest(name)) {
      assert.equal(runnerOf(name, kept), 'node:test')
    }
  }
  // The files that also run inside app images, as the placement list marks them.
  const mounted = JSON.parse(readFileSync(join(root, 'intake-server/tests/placement.json'), 'utf8'))
    .filter((entry) => entry.reason === 'vm-mounted')
    .map((entry) => entry.file)
  assert.deepEqual([...keptOnNodeTest('intake-server')].sort(), mounted.sort())
  assert.throws(() => runnerOf('frontend', 'src/a.test.ts'), /no test projects/)
})

test('a run reports to the files its environment names, and to the terminal alone without one', () => {
  assert.deepEqual(reporting({}), { reporters: ['default'], outputFile: {} })
  const all = reporting({
    TEST_VITEST_JSON: 'report.json',
    TEST_VITEST_JUNIT: 'junit.xml',
    TEST_INVENTORY: 'inventory.jsonl',
  })
  assert.deepEqual(all.outputFile, { json: 'report.json', junit: 'junit.xml' })
  assert.deepEqual(all.reporters.slice(0, 3), ['default', 'json', 'junit'])
  assert.match(all.reporters[3], /vitest-inventory-reporter\.mjs$/)
  assert.deepEqual(reporting({ TEST_VITEST_JUNIT: 'junit.xml' }), {
    reporters: ['default', 'junit'],
    outputFile: { junit: 'junit.xml' },
  })
})

test('the tooling and the frontend load one copy of Vitest', () => {
  // The shared runner restores what `vi` in a test file recorded, so both must be one module.
  assert.equal(
    realpathSync(join(root, 'frontend/node_modules/vitest')),
    realpathSync(join(root, 'node_modules/vitest')),
  )
})

for (const [packageName, project] of [
  ['test-kit', 'unit'],
  ['media-decoder', 'unit'],
  ['media-decoder', 'policy'],
  ['contracts', 'unit'],
  ['contracts', 'policy'],
]) {
  test(`${packageName} ${project} files fail on a write the code under test catches`, () => {
    const { status, report, output } = runProbe(packageName, project, SWALLOWED_WRITE)
    assert.equal(report.numTotalTests, 1, output)
    assert.notEqual(status, 0, output)
    assert.match(output, /test_placement_guard: fs-write/)
  })
}

test('a guarded file may do what its leading comment allows, with a reason', () => {
  const { status, report, output } = runProbe(
    'contracts',
    'unit',
    `// test-placement-allow: fs-write makes and removes one scratch directory
import { test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('writes a temporary directory', () => {
  rmSync(mkdtempSync(join(tmpdir(), 'node-vitest-probe-')), { recursive: true })
})
`,
  )
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 1, output)
})

test('the deep contract comparison has its own deadline and keeps the optimiser capped', () => {
  const byName = new Map(vitestProjects('contracts').map(({ test }) => [test.name, test]))
  assert.equal(byName.get('contract').testTimeout, 120_000)
  assert.deepEqual(byName.get('contract').execArgv, [])
  assert.equal(byName.get('deep').testTimeout, 18 * 60_000)
  assert.deepEqual(byName.get('deep').execArgv, ['--max-opt=1'])
  assert.equal(byName.get('unit').execArgv.includes('--max-opt=1'), false)
})

test('the Contracts deep job compares the whole corpus, not the sample', () => {
  const workflow = readFileSync(join(root, '.github/workflows/test.yml'), 'utf8')
  const job = workflow.slice(
    workflow.indexOf('\n  contracts-deep:\n'),
    workflow.indexOf('\n  e2e:\n'),
  )
  assert.deepEqual(job.match(/^ *TEST_PROFILE: .*$/gm), ['      TEST_PROFILE: deep'])
  assert.match(job, /@invimport\/contracts test:deep\n/)
})

test('a deep run gives each case longer, and leaves the contract comparison its own deadline', () => {
  const deadlines = (name, env) =>
    Object.fromEntries(
      vitestProjects(name, undefined, env).map(({ test }) => [test.name, test.testTimeout]),
    )
  assert.equal(deadlines('intake-server', { TEST_PROFILE: 'ci' }).unit, 120_000)
  assert.equal(deadlines('intake-server', { TEST_PROFILE: 'deep' }).unit, 300_000)
  const contracts = deadlines('contracts', { TEST_PROFILE: 'deep' })
  assert.deepEqual([contracts.unit, contracts.deep], [300_000, 18 * 60_000])
})

test('a project outside the guard may write', () => {
  const { status, report, output } = runProbe(
    'test-kit',
    'integration',
    `
import { test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('writes a temporary directory', () => {
  rmSync(mkdtempSync(join(tmpdir(), 'node-vitest-probe-')), { recursive: true })
})
`,
  )
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 1, output)
})

test('a spy and fake timers set in one test are gone in the next', () => {
  const { status, report, output } = runProbe(
    'test-kit',
    'unit',
    `
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'

const target = { read: () => 'real' }

test('sets a spy and a fake clock, and undoes neither', () => {
  vi.useFakeTimers()
  vi.spyOn(target, 'read').mockImplementation(() => 'fake')
  assert.equal(target.read(), 'fake')
})

test('sees the real method and the real clock', () => {
  assert.equal(target.read(), 'real')
  assert.equal(vi.isFakeTimers(), false)
})
`,
  )
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 2, output)
})

test("a test's cleanups run last-registered first, then the clock is real, then afterAll", () => {
  const { status, report, output } = runProbe(
    'test-kit',
    'unit',
    `
import assert from 'node:assert/strict'
import { afterAll, describe, test, vi } from 'vitest'

const log: string[] = []
const target = { read: () => 'real' }

describe('order', () => {
  function state() {
    return (vi.isFakeTimers() ? 'fake' : 'real') + ' clock, ' + target.read() + ' method'
  }

  afterAll(() => {
    log.push('afterAll: ' + state())
    assert.deepEqual(log, [
      'second cleanup: fake clock, fake method',
      'first cleanup: fake clock, fake method',
      'next test: real clock, real method',
      'afterAll: real clock, real method',
    ])
  })

  test('registers two cleanups under a fake clock', (t) => {
    vi.useFakeTimers()
    vi.spyOn(target, 'read').mockImplementation(() => 'fake')
    t.onTestFinished(() => {
      log.push('first cleanup: ' + state())
    })
    t.onTestFinished(() => {
      log.push('second cleanup: ' + state())
    })
  })

  test('runs after them', () => {
    log.push('next test: ' + state())
  })
})
`,
  )
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 2, output)
})

test("a suite's timeout bounds each case, not the cases together", () => {
  // The built-in runner's suite timeout is one deadline for the whole suite. A converted suite
  // that needs that deadline cannot get it from this option.
  const { status, report, output } = runProbe(
    'test-kit',
    'unit',
    `
import { describe, test } from 'vitest'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('two short cases', { timeout: 400 }, () => {
  test('first', () => wait(250))
  test('second', () => wait(250))
})

describe('one long case', { timeout: 100 }, () => {
  test('overruns', () => wait(300))
})
`,
  )
  assert.notEqual(status, 0, output)
  assert.equal(report.numPassedTests, 2, output)
  assert.equal(report.numFailedTests, 1, output)
  assert.match(output, /timed out in 100ms/)
})

test('concurrent cases are refused in a Node package', () => {
  const { status, output } = runProbe(
    'test-kit',
    'unit',
    `
import { test } from 'vitest'

test.concurrent('a', () => {})
test.concurrent('b', () => {})
`,
  )
  assert.notEqual(status, 0, output)
  assert.match(output, /concurrent tests are not allowed here: a, b/)
})

test('a case outside every suite fails in an intake project', () => {
  const { status, output } = runIntakeProbe(
    `
import { describe, test } from 'vitest'

describe('inside', () => {
  test('a', () => {})
})

test('stray', () => {})
`,
  )
  assert.notEqual(status, 0, output)
  assert.match(output, /test outside a suite in src\/probe\.test\.ts: stray/)
})

test('cases inside suites pass, and a package without the rule takes a case outside one', () => {
  const inside = runIntakeProbe(
    `
import { describe, test } from 'vitest'

describe('inside', () => {
  describe('nested', () => {
    test('a', () => {})
  })
})
`,
  )
  assert.equal(inside.status, 0, inside.output)
  assert.equal(inside.report.numPassedTests, 1, inside.output)

  const off = runProbe(
    'test-kit',
    'unit',
    `
import { test } from 'vitest'

test('stray', () => {})
`,
  )
  assert.equal(off.status, 0, off.output)
})

test("intake's own projects take unit and policy files by suffix, guarded, and no other kind", () => {
  const suite = (name) => `
import { describe, test } from 'vitest'
import { writeFileSync } from 'node:fs'

describe(${JSON.stringify(name)}, () => {
  test('writes beside itself', () => {
    try {
      writeFileSync(new URL('./written-' + ${JSON.stringify(name)}, import.meta.url), 'x')
    } catch {
      // swallowed on purpose
    }
  })
})
`
  const files = {
    'src/a/unit.test.ts': suite('unit'),
    'tests/b/audit.policy.test.ts': suite('policy'),
    'src/a/routes.integration.test.ts': suite('integration'),
    'tests/b/child.functional.test.ts': suite('functional'),
    'tests/b/host.functional.serial.test.ts': suite('serial'),
    // The projects' setup file; the stand-in package has no logger to quieten.
    'tests/support/quiet-logs.ts': '',
  }
  const configuration =
    "export default { test: { projects: projects.vitestProjects('intake-server') } }"
  for (const [project, collected] of [
    ['unit', 'src/a/unit.test.ts'],
    ['policy', 'tests/b/audit.policy.test.ts'],
  ]) {
    const { status, report, output } = runInStandIn('intake-server', files, configuration, [
      '--project',
      project,
    ])
    assert.deepEqual(
      report.testResults.map((result) => result.name.split('/intake-server/')[1]),
      [collected],
      output,
    )
    assert.notEqual(status, 0, output)
    assert.match(output, /test_placement_guard: fs-write/)
  }
})

test('an intake unit file may write temporary files and nowhere else', () => {
  const allowed = runIntakeProbe(`
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'vitest'

describe('probe', () => {
test('writes under the temporary directory', () => {
  const directory = mkdtempSync(join(tmpdir(), 'intake-probe-'))
  writeFileSync(join(directory, 'a.json'), '{}')
  rmSync(directory, { recursive: true })
})
})
`)
  assert.equal(allowed.status, 0, allowed.output)
  assert.equal(allowed.report.numPassedTests, 1, allowed.output)

  const refused = runIntakeProbe(`
import { writeFileSync } from 'node:fs'
import { describe, test } from 'vitest'

describe('probe', () => {
test('writes beside itself', () => {
  try {
    writeFileSync(new URL('./written.json', import.meta.url), '{}')
  } catch {
    // swallowed on purpose
  }
})
})
`)
  assert.notEqual(refused.status, 0, refused.output)
  assert.match(refused.output, /test_placement_guard: fs-write in .*probe\.test\.ts/)
})

test("intake's integration project sweeps first, lets a file write what it owns and refuses it a child", () => {
  const files = {
    'src/a/routes.integration.test.ts': `
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { describe, test } from 'vitest'

describe('routes', () => {
  test('writes beside itself', () => {
    writeFileSync(new URL('./written', import.meta.url), 'x')
  })
  test('starts a child', () => {
    try {
      spawnSync(process.execPath, ['-e', ''])
    } catch {
      // swallowed on purpose
    }
  })
})
`,
    'src/a/unit.test.ts': "import { test } from 'vitest'\ntest('stray', () => {})\n",
    'tests/support/global-setup.ts':
      "export function setup() {\n  process.stderr.write('the sweep ran\\n')\n}\n",
    'tests/support/quiet-logs.ts': '',
  }
  const configuration =
    "export default { test: { projects: projects.vitestProjects('intake-server') } }"
  const { status, report, output } = runInStandIn('intake-server', files, configuration, [
    '--project',
    'integration',
  ])
  assert.deepEqual(
    report.testResults.map((result) => result.name.split('/intake-server/')[1]),
    ['src/a/routes.integration.test.ts'],
    output,
  )
  assert.match(output, /the sweep ran/)
  assert.equal(report.numPassedTests, 1, output)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: process/)

  const unswept = runInStandIn(
    'intake-server',
    files,
    configuration,
    ['--project', 'integration'],
    { INTAKE_TEST_NO_SWEEP: '1' },
  )
  assert.equal(unswept.report.numPassedTests, 1, unswept.output)
  assert.doesNotMatch(unswept.output, /the sweep ran/)
})

test('an intake unit file cannot replace its process, even when it catches the refusal', () => {
  const { status, report, output } = runIntakeProbe(`
import assert from 'node:assert/strict'
import { execve } from 'node:process'
import { describe, test } from 'vitest'

describe('probe', () => {
for (const [name, replace] of [['the global', process.execve], ['the named import', execve]] as const) {
test('tries to exec through ' + name, () => {
  let refused = false
  try {
    replace.call(process, '/usr/bin/true', ['true'], {})
  } catch (error) {
    refused = (error as { code?: string }).code === 'TEST_PLACEMENT_GUARD'
  }
  assert.equal(refused, true)
})
}
})
`)
  assert.equal(report.numTotalTests, 2, output)
  assert.equal(report.numFailedTests, 2, output)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: process in .*\(process\.execve\)/)
})

test('a launch from an exit listener never happens under Vitest', () => {
  // Under the built-in runner this listener runs and the guard refuses it. A forked Vitest worker
  // is stopped without running exit listeners, and the guard stays on in case that changes.
  const marker = join(tmpdir(), `intake-probe-exit-${process.pid}-${Date.now()}`)
  const { report, output } = runIntakeProbe(`
import { execFileSync } from 'node:child_process'
import { describe, test } from 'vitest'

process.on('exit', () => {
  try {
    execFileSync('touch', [${JSON.stringify(marker)}])
  } catch {
    // swallowed on purpose
  }
})

describe('probe', () => {
  test('passes, then cleans up at exit', () => {})
})
`)
  try {
    assert.equal(report.numPassedTests, 1, output)
    assert.throws(() => readFileSync(marker), /ENOENT/, 'the launch ran')
  } finally {
    rmSync(marker, { force: true })
  }
})

test('a launch after the file ends is still refused', () => {
  const marker = join(tmpdir(), `intake-probe-late-${process.pid}-${Date.now()}`)
  const { status, output } = runIntakeProbe(`
import { execFileSync } from 'node:child_process'
import { afterAll, describe, test } from 'vitest'

describe('probe', () => {
  test('passes', () => {})
})

afterAll(() => {
  setImmediate(() => {
    try {
      execFileSync('touch', [${JSON.stringify(marker)}])
    } catch {
      // swallowed on purpose
    }
  })
})
`)
  try {
    assert.throws(() => readFileSync(marker), /ENOENT/, `the launch ran\n${output}`)
    assert.notEqual(status, 0, output)
    assert.match(output, /test_placement_guard: process in /)
  } finally {
    rmSync(marker, { force: true })
  }
})

/** Runs functional probe files through intake's real `functional` or `functional-serial` project. */
function runFunctional(files, { project = 'functional', env = {} } = {}) {
  return runInStandIn(
    'intake-server',
    {
      ...files,
      'tests/support/global-setup.ts':
        "export function setup() {\n  process.stderr.write('the sweep ran\\n')\n}\n",
      'tests/support/quiet-logs.ts': '',
    },
    "export default { test: { projects: projects.vitestProjects('intake-server') } }",
    ['--project', project],
    env,
  )
}

const functionalProbe = (body) => `
import { spawnSync } from 'node:child_process'
import { describe, test } from 'vitest'

describe('probe', () => {
  ${body}
})
`
const STARTS_NOTHING = functionalProbe("test('starts nothing', () => {})")
const STARTS_A_PROCESS = functionalProbe(
  "test('starts a process', () => {\n    spawnSync(process.execPath, ['-e', ''])\n  })",
)

test('a functional file that runs a case must start a process, under the real project', () => {
  const nothing = runFunctional({ 'src/a/nothing.functional.test.ts': STARTS_NOTHING })
  assert.notEqual(nothing.status, 0, nothing.output)
  assert.match(
    nothing.output,
    /functional file started no process in src\/a\/nothing\.functional\.test\.ts/,
  )
  // The case itself passed: the verdict is on the file.
  assert.equal(nothing.report.numPassedTests, 1, nothing.output)

  const started = runFunctional({ 'src/a/started.functional.test.ts': STARTS_A_PROCESS })
  assert.equal(started.status, 0, started.output)
  assert.match(started.output, /the sweep ran/)

  // A file that runs no case is outside the rule: skipped where it is declared, or as it runs.
  for (const skipping of [
    "test.skip('starts nothing', () => {})",
    "test('starts nothing', { skip: true }, () => {})",
    "test('starts nothing', (context) => {\n    context.skip('not here')\n  })",
  ]) {
    const skipped = runFunctional({ 'src/a/skipped.functional.test.ts': functionalProbe(skipping) })
    assert.equal(skipped.status, 0, skipping + skipped.output)
  }

  // One case that starts a process covers the file, as under the built-in runner.
  const mixed = runFunctional({
    'src/a/mixed.functional.test.ts': functionalProbe(
      "test('starts nothing', () => {})\n  test('starts a process', () => {\n    spawnSync(process.execPath, ['-e', ''])\n  })",
    ),
  })
  assert.equal(mixed.status, 0, mixed.output)
})

test('each functional file gets its own verdict, and a failing case does not hide it', () => {
  const { status, report, output } = runFunctional({
    'src/a/nothing.functional.test.ts': STARTS_NOTHING,
    'src/a/started.functional.test.ts': STARTS_A_PROCESS,
    'src/a/failing.functional.test.ts': functionalProbe(
      "test('fails and starts nothing', () => {\n    throw new Error('refused')\n  })",
    ),
  })
  assert.notEqual(status, 0, output)
  const failed = report.testResults
    .filter((result) => result.status === 'failed')
    .map((result) => result.name.split('/intake-server/')[1])
    .sort()
  assert.deepEqual(failed, ['src/a/failing.functional.test.ts', 'src/a/nothing.functional.test.ts'])
  assert.match(output, /started no process in src\/a\/failing\.functional\.test\.ts/)
})

test('a name filter lifts the functional verdict and keeps the capability checks', () => {
  const filtered = runFunctional(
    { 'src/a/nothing.functional.test.ts': STARTS_NOTHING },
    { env: { INTAKE_TEST_CASE_FILTER: '1' } },
  )
  assert.equal(filtered.status, 0, filtered.output)
})

test('the serial project holds a serial file to the same rule and leaves the functional files out', () => {
  const files = {
    'src/a/nothing.functional.serial.test.ts': STARTS_NOTHING,
    'src/a/started.functional.test.ts': STARTS_A_PROCESS,
  }
  const serial = runFunctional(files, { project: 'functional-serial' })
  assert.notEqual(serial.status, 0, serial.output)
  assert.deepEqual(
    serial.report.testResults.map((result) => result.name.split('/intake-server/')[1]),
    ['src/a/nothing.functional.serial.test.ts'],
  )
  assert.match(serial.output, /functional file started no process/)

  const functional = runFunctional(files)
  assert.equal(functional.status, 0, functional.output)
  assert.deepEqual(
    functional.report.testResults.map((result) => result.name.split('/intake-server/')[1]),
    ['src/a/started.functional.test.ts'],
  )
})

test('a mounted file is not collected by the functional project', () => {
  const [mounted] = keptOnNodeTest('intake-server')
  const { report, output } = runFunctional({
    [mounted]: "import { test } from 'node:test'\ntest('mounted', () => {})\n",
    'src/a/started.functional.test.ts': STARTS_A_PROCESS,
  })
  assert.deepEqual(
    report.testResults.map((result) => result.name.split('/intake-server/')[1]),
    ['src/a/started.functional.test.ts'],
    output,
  )
})

test('the shards of a package run every file once', () => {
  // `vitest list` ignores `--shard`, so the files come from real runs.
  const files = (shard) => {
    const { status, report, output } = runVitest(join(root, 'test-kit'), shard)
    assert.equal(status, 0, output)
    return report.testResults.map(({ name }) => name).sort()
  }
  const whole = files([])
  const shards = [files(['--shard=1/2']), files(['--shard=2/2'])]
  assert.ok(whole.length > 2)
  assert.ok(shards.every((shard) => shard.length > 0))
  assert.deepEqual([...shards[0], ...shards[1]].sort(), whole)
})

test('a global setup runs once before the files, and files can run one at a time', () => {
  const log = join(tmpdir(), `intake-probe-order-${process.pid}-${Date.now()}`)
  const file = `
import { appendFileSync } from 'node:fs'
import { describe, test } from 'vitest'

describe('one file', () => {
  test('holds the only slot', async () => {
    appendFileSync(${JSON.stringify(log)}, 'start\\n')
    await new Promise((resolve) => setTimeout(resolve, 150))
    appendFileSync(${JSON.stringify(log)}, 'end\\n')
  })
})
`
  try {
    const { status, report, output } = runIntakeProbe(file, {
      files: {
        'src/second.test.ts': file,
        'setup.mjs': `import { appendFileSync } from 'node:fs'
export default function setup() {
  appendFileSync(${JSON.stringify(log)}, 'setup\\n')
}
`,
      },
      options: { globalSetup: ['./setup.mjs'], fileParallelism: false },
    })
    assert.equal(status, 0, output)
    assert.equal(report.numPassedTests, 2, output)
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
      'setup',
      'start',
      'end',
      'start',
      'end',
    ])
  } finally {
    rmSync(log, { force: true })
  }
})
