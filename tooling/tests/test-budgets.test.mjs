import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { evaluate, nodeTestKind, readJunit, readVitest, run } = require('../test-budgets/report.cjs')
const { nextReference } = require('../test-budgets/update-reference.cjs')

// The paths each producer really writes: absolute in reports, frontend-relative in the list.
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')

// A node:test JUnit report as Node 24 writes it: one testcase per leaf test, with its file.
const JUNIT = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testcase name="decides a continuation" time="0.200000" classname="test" file="${ROOT}/intake-server/src/agents/continuation.test.ts"/>
  <testcase name="decides a stop" time="0.300000" classname="test" file="${ROOT}/intake-server/src/agents/continuation.test.ts"/>
  <testsuite name="a parent with subtests">
    <testcase name="first" time="1.000000" classname="test" file="${ROOT}/intake-server/src/agents/child.integration.test.ts"/>
  </testsuite>
  <testcase name="legacy" time="2.500000" classname="test" file="${ROOT}/intake-server/tests/legacy.test.ts"/>
</testsuites>
`

// A Vitest JSON report: per-file start and end span the cases only, not import or setup.
const VITEST = {
  testResults: [
    {
      name: `${ROOT}/frontend/src/lifecycle/write-gate.dom.test.ts`,
      startTime: 1000,
      endTime: 1050,
      assertionResults: [{ fullName: 'gates writes', duration: 40 }],
    },
    {
      name: `${ROOT}/frontend/src/App.feature.test.tsx`,
      startTime: 2000,
      endTime: 18000,
      assertionResults: [
        { fullName: 'renders the app', duration: 16000 },
        { fullName: 'navigates', duration: 2000 },
      ],
    },
  ],
}

const VITEST_PROJECTS = [
  { file: 'src/lifecycle/write-gate.dom.test.ts', projectName: 'unit-dom' },
  { file: 'src/App.feature.test.tsx', projectName: 'feature' },
]

const NO_BUDGETS = { perFileSeconds: {}, perTestSeconds: {}, elapsedSeconds: {}, enforced: [] }

test('node:test files are timed as the sum of their leaf cases', () => {
  const files = readJunit(JUNIT, 'intake-server')
  const byFile = Object.fromEntries(files.map((file) => [file.file, file]))
  assert.equal(byFile['intake-server/src/agents/continuation.test.ts'].seconds.toFixed(2), '0.50')
  assert.equal(byFile['intake-server/src/agents/continuation.test.ts'].kind, 'unit')
  assert.equal(byFile['intake-server/src/agents/child.integration.test.ts'].kind, 'integration')
  assert.equal(byFile['intake-server/tests/legacy.test.ts'].kind, 'unclassified')
})

test('budget classification keeps package kinds separate from retired intake directories', () => {
  assert.equal(nodeTestKind('contracts/src/schemas.contract.test.ts'), 'contract')
  assert.equal(nodeTestKind('contracts/src/equivalence.deep.test.ts'), 'contract')
  assert.equal(nodeTestKind('contracts/src/testing/builders.test.ts'), 'unit')
  assert.equal(nodeTestKind('contracts/tests/generate/policy.contract.test.ts'), 'contract')
  assert.equal(nodeTestKind('media-decoder/src/logo-match.policy.test.ts'), 'policy')
  assert.equal(nodeTestKind('test-kit/src/io.integration.test.ts'), 'integration')
  assert.equal(nodeTestKind('contracts/tests/contract/local/schemas.test.ts'), 'unclassified')
  assert.equal(nodeTestKind('intake-server/src/schemas.contract.test.ts'), 'unit')
  assert.equal(nodeTestKind('intake-server/tests/pg/capture.test.ts'), 'unclassified')
  assert.equal(nodeTestKind('intake-server/tests/unit/local/capture.test.ts'), 'unclassified')
  assert.equal(nodeTestKind('intake-server/tests/area/example.integration.test.ts'), 'integration')
})

test('Vitest files take their kind from their project', () => {
  const files = readVitest(VITEST, 'frontend', VITEST_PROJECTS)
  assert.deepEqual(
    files.map((file) => [file.file, file.kind, file.seconds]),
    [
      ['frontend/src/lifecycle/write-gate.dom.test.ts', 'unit', 0.05],
      ['frontend/src/App.feature.test.tsx', 'feature', 16],
    ],
  )
})

test('a report-only budget never fails', () => {
  const files = readJunit(JUNIT, 'intake-server')
  const budgets = { ...NO_BUDGETS, perFileSeconds: { unit: 0.1 } }
  const result = evaluate(files, {}, budgets, [])
  assert.deepEqual(result.violations, [])
  assert.equal(result.notices.length, 1)
  assert.match(
    result.notices[0],
    /continuation\.test\.ts: 0\.50 s over the unit budget of 0\.1 s \(report only\)/,
  )
})

test('an enforced budget fails a file over it', () => {
  const files = readJunit(JUNIT, 'intake-server')
  const budgets = { ...NO_BUDGETS, perFileSeconds: { unit: 0.1 }, enforced: ['file:unit'] }
  const result = evaluate(files, {}, budgets, [])
  assert.equal(result.violations.length, 1)
})

test("a package's enforced budget fails its own file over it, and no other package's", () => {
  const files = readJunit(JUNIT, 'intake-server')
  const own = {
    ...NO_BUDGETS,
    perFileSeconds: { unit: 0.1 },
    enforced: ['file:intake-server:unit'],
  }
  assert.equal(evaluate(files, {}, own, []).violations.length, 1)
  const other = { ...NO_BUDGETS, perFileSeconds: { unit: 0.1 }, enforced: ['file:frontend:unit'] }
  const result = evaluate(files, {}, other, [])
  assert.deepEqual(result.violations, [])
  assert.match(result.notices[0], /\(report only\)/)
})

test('the unit budget is enforced in every package, and the component budget in the frontend', () => {
  const budgets = JSON.parse(readFileSync(join(ROOT, 'tooling/test-budgets/budgets.json'), 'utf8'))
  const files = budgets.enforced.filter((key) => key.startsWith('file:'))
  assert.deepEqual(files, [
    'file:intake-server:unit',
    'file:contracts:unit',
    'file:media-decoder:unit',
    'file:test-kit:unit',
    'file:frontend:unit',
    'file:frontend:component',
  ])
})

test('every fast run has an enforced elapsed gate, and every gate a value', () => {
  const budgets = JSON.parse(readFileSync(join(ROOT, 'tooling/test-budgets/budgets.json'), 'utf8'))
  const gates = budgets.enforced.filter((key) => key.startsWith('elapsed:'))
  assert.deepEqual(gates, [
    'elapsed:contracts test:unit',
    'elapsed:media-decoder test:unit',
    'elapsed:test-kit test:unit',
    'elapsed:intake-server test:unit',
    'elapsed:frontend unit',
    'elapsed:frontend unit-dom',
    'elapsed:frontend policy',
  ])
  for (const gate of gates) {
    const limit = budgets.elapsedSeconds[gate.slice('elapsed:'.length)]
    // A gate that scales still ends at a fixed ceiling.
    assert.ok((typeof limit === 'number' ? limit : limit.ceiling) >= 10, gate)
  }
})

test('an allow entry with its issue keeps an enforced file from failing', () => {
  const files = readJunit(JUNIT, 'intake-server')
  const budgets = { ...NO_BUDGETS, perFileSeconds: { unit: 0.1 }, enforced: ['file:unit'] }
  const allow = [{ file: 'intake-server/src/agents/continuation.test.ts', issue: 484 }]
  const result = evaluate(files, {}, budgets, allow)
  assert.deepEqual(result.violations, [])
  assert.match(result.notices[0], /\(allowed, #484\)/)
})

test('the per-test feature budget fails a slow feature test even when Vitest passed it', () => {
  const files = readVitest(VITEST, 'frontend', VITEST_PROJECTS)
  const budgets = { ...NO_BUDGETS, perTestSeconds: { feature: 5 }, enforced: ['test:feature'] }
  const result = evaluate(files, {}, budgets, [])
  assert.deepEqual(result.violations, [
    'frontend/src/App.feature.test.tsx > renders the app: 16.00 s over the feature per-test budget of 5 s',
  ])
})

test('a slow import passes its file budget but fails its project’s elapsed gate', () => {
  // The file's cases take 50 ms; the project run took 9 s because the import was slow.
  const files = readVitest(VITEST, 'frontend', VITEST_PROJECTS).filter(
    (file) => file.kind === 'unit',
  )
  const budgets = {
    ...NO_BUDGETS,
    perFileSeconds: { unit: 1 },
    elapsedSeconds: { 'frontend unit-dom': 5 },
    enforced: ['file:unit', 'elapsed:frontend unit-dom'],
  }
  const result = evaluate(files, { 'frontend unit-dom': 9 }, budgets, [])
  assert.deepEqual(result.violations, ['frontend unit-dom: 9.00 s elapsed over its gate of 5 s'])
})

test('the summary suggests twice the 95th percentile per kind', () => {
  const files = Array.from({ length: 20 }, (_, index) => ({
    file: `f${index}`,
    kind: 'unit',
    seconds: index + 1,
    tests: [],
  }))
  const [row] = evaluate(files, {}, NO_BUDGETS, []).summary
  assert.equal(row.p95, 19)
  assert.equal(row.suggested, 38)
})

test('the command prints Markdown and fails only on an enforced violation', () => {
  const directory = mkdtempSync(join(tmpdir(), 'test-budgets-'))
  try {
    const junit = join(directory, 'intake.xml')
    const budgetsFile = join(directory, 'budgets.json')
    const allowFile = join(directory, 'allow.json')
    writeFileSync(junit, JUNIT)
    writeFileSync(allowFile, '[]')
    writeFileSync(budgetsFile, JSON.stringify(NO_BUDGETS))
    const quiet = run([
      '--junit',
      `intake-server=${junit}`,
      '--budgets',
      budgetsFile,
      '--allow',
      allowFile,
    ])
    assert.equal(quiet.failed, false)
    assert.match(quiet.text, /^## Test speed/)
    assert.match(quiet.text, /\| unit \| 1 \|/)
    writeFileSync(
      budgetsFile,
      JSON.stringify({
        ...NO_BUDGETS,
        perFileSeconds: { unclassified: 1 },
        enforced: ['file:unclassified'],
      }),
    )
    const failing = run([
      '--junit',
      `intake-server=${junit}`,
      '--budgets',
      budgetsFile,
      '--allow',
      allowFile,
    ])
    assert.equal(failing.failed, true)
    assert.match(failing.text, /Over budget \(fails\)/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a Vitest report without its package, or a frontend one without its project list, is refused', () => {
  assert.throws(() => run(['--vitest', 'report.json']), /--vitest needs <package>=<report\.json>/)
  assert.throws(
    () => run(['--vitest-projects', 'list.json']),
    /--vitest-projects needs <package>=<list\.json>/,
  )
  assert.throws(
    () => run(['--vitest', 'frontend=report.json']),
    /--vitest frontend=… needs --vitest-projects frontend=…/,
  )
})

const {
  RUNS,
  mergeReports,
  parseCli,
  planRuns,
  projectArguments,
  selectedRuns,
} = require('../test-budgets/vitest-projects.cjs')
const { PROJECTS } = require('../test-placement/vitest-collection.cjs')

test('per-project Vitest reports merge into one', () => {
  const merged = mergeReports([
    {
      numTotalTests: 2,
      numPassedTests: 2,
      numFailedTests: 0,
      numPendingTests: 0,
      success: true,
      testResults: [{ name: 'a' }],
    },
    {
      numTotalTests: 1,
      numPassedTests: 0,
      numFailedTests: 1,
      numPendingTests: 0,
      success: false,
      testResults: [{ name: 'b' }],
    },
  ])
  assert.equal(merged.numTotalTests, 3)
  assert.equal(merged.success, false)
  assert.deepEqual(
    merged.testResults.map((result) => result.name),
    ['a', 'b'],
  )
})

test('runs are planned from the collection list before anything is timed', () => {
  const collected = [
    { file: 'src/a.test.ts', projectName: 'unit' },
    { file: 'src/b.test.tsx', projectName: 'component' },
    { file: 'src/c.test.tsx', projectName: 'feature' },
  ]
  const runs = [['unit'], ['policy'], ['component', 'feature'], ['scripts']]
  const declaredEmpty = new Set(['policy'])
  assert.deepEqual(planRuns(collected, { runs, declaredEmpty }), {
    planned: [['unit'], ['component', 'feature']],
    notes: ['frontend policy: no files, declared empty; not run'],
    problems: ['frontend scripts: no files collected'],
  })
  const withoutFeature = collected.filter((entry) => entry.projectName !== 'feature')
  assert.deepEqual(planRuns(withoutFeature, { runs, declaredEmpty }).problems, [
    'frontend feature: no files collected',
    'frontend scripts: no files collected',
  ])
})

test('a run names each of its projects', () => {
  assert.deepEqual(projectArguments(['component', 'feature'], 'r.json').slice(0, 5), [
    'run',
    '--project',
    'component',
    '--project',
    'feature',
  ])
  // A measured run gets the longer deadlines that instrumented tests need.
  const plain = projectArguments(['feature'], 'r.json')
  const measured = projectArguments(['feature'], 'r.json', { measured: true })
  assert.deepEqual(measured, [...plain, '--testTimeout=120000', '--hookTimeout=120000'])
})

test('every Vitest project is in exactly one CI run', () => {
  assert.deepEqual(RUNS.flat().sort(), [...PROJECTS].sort())
})

test('a CI job can run one project subset from the full collection list', () => {
  assert.deepEqual(selectedRuns({ only: ['component'] }), [['component']])
  assert.deepEqual(
    selectedRuns({ except: ['component'] }),
    RUNS.filter((projects) => !projects.includes('component')),
  )
  const collected = [
    { file: 'src/a.test.ts', projectName: 'unit' },
    { file: 'src/b.test.tsx', projectName: 'component' },
  ]
  assert.deepEqual(planRuns(collected, { runs: selectedRuns({ only: ['component'] }) }), {
    planned: [['component']],
    notes: [],
    problems: [],
  })
  assert.deepEqual(parseCli(['out', 'list.json', 'coverage', '[]', '--only', 'component']).runs, [
    ['component'],
  ])
  assert.throws(() => selectedRuns({ only: ['component'], except: ['unit'] }), /not both/)
  assert.throws(() => selectedRuns({ only: ['nope'] }), /unknown project nope/)
  assert.throws(() => parseCli(['out', 'list.json', '--only']), /needs a project name/)
})

test('a missing report is noted, not fatal', () => {
  const result = run(['--junit', 'contracts=/nonexistent/contracts.xml'])
  assert.equal(result.failed, false)
  assert.match(result.text, /Missing report: `\/nonexistent\/contracts\.xml`/)
})

test('the full per-file data comes back for the artifact', () => {
  const directory = mkdtempSync(join(tmpdir(), 'speed-json-'))
  try {
    const junit = join(directory, 'contracts.xml')
    writeFileSync(junit, JUNIT)
    const result = run(['--junit', `intake-server=${junit}`, '--title', 'Intake integration speed'])
    assert.match(result.text, /^## Intake integration speed$/m)
    assert.equal(result.data.files.length, 3)
    assert.ok(result.data.files.every((file) => Array.isArray(file.tests)))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a JUnit case whose name holds XML punctuation keeps its file and time', () => {
  // As Node 24's JUnit reporter writes it: '>' raw, the rest as entities.
  const xml = `<testsuites>
<testcase name="value > limit &amp; &quot;quoted&quot; &lt;tag> it's" time="0.250000" classname="test" file="${ROOT}/intake-server/src/limits.test.ts"/>
</testsuites>`
  const [file] = readJunit(xml, 'intake-server')
  assert.equal(file.file, 'intake-server/src/limits.test.ts')
  assert.equal(file.seconds, 0.25)
  assert.deepEqual(file.tests, [{ name: `value > limit & "quoted" <tag> it's`, seconds: 0.25 }])
})

test('a JUnit case whose name holds an invalid numeric reference keeps its time', () => {
  // As Node 24's JUnit reporter writes a name containing `&#1114112;`.
  const xml = `<testsuites>
<testcase name="rejects invalid entity &amp;#1114112; and &#1114112;" time="0.125000" classname="test" file="${ROOT}/intake-server/src/entities.test.ts"/>
</testsuites>`
  const [file] = readJunit(xml, 'intake-server')
  assert.equal(file.seconds, 0.125)
  assert.deepEqual(file.tests, [
    { name: 'rejects invalid entity &#1114112; and &#1114112;', seconds: 0.125 },
  ])
})

test('a test case quoted in a JUnit diagnostic comment is not counted', () => {
  // Node 24 writes \`t.diagnostic()\` text as an XML comment beside the case.
  const xml = `<testsuites>
<testcase name="logs a report" time="0.010000" classname="test" file="${ROOT}/intake-server/src/logs.test.ts">
<!-- <testcase name="phantom" time="42" file="${ROOT}/intake-server/src/phantom.test.ts"/> -->
</testcase>
</testsuites>`
  const files = readJunit(xml, 'intake-server')
  assert.deepEqual(
    files.map((file) => file.file),
    ['intake-server/src/logs.test.ts'],
  )
})

test('a missing elapsed file is reported as missing, not thrown', () => {
  const missing = join(tmpdir(), `no-elapsed-${process.pid}.json`)
  const { data } = run(['--elapsed-file', missing])
  assert.deepEqual(data.missing, [missing])
})

test('every allow entry names a file that exists and the issue that tracks it', () => {
  const allow = JSON.parse(readFileSync(join(ROOT, 'tooling/test-budgets/allow.json'), 'utf8'))
  for (const entry of allow) {
    assert.ok(existsSync(join(ROOT, entry.file)), entry.file)
    assert.ok(Number.isInteger(entry.issue) && entry.issue > 0, entry.file)
  }
})

function timedFiles(pkg, count, seconds) {
  return Array.from({ length: count }, (_, index) => ({
    file: `${pkg}/src/f${index}.test.tsx`,
    package: pkg,
    kind: 'component',
    seconds,
    tests: [],
  }))
}

const SCALED_BUDGETS = {
  ...NO_BUDGETS,
  perFileSeconds: { component: 10 },
  elapsedSeconds: { 'frontend component': 100 },
  enforced: ['file:frontend:component', 'elapsed:frontend component'],
  runSpeed: { minimumFileSeconds: 0.05, minimumFiles: 20, referenceMedianSeconds: { frontend: 1 } },
}

test('a run slower across the board scales file budgets, but a file slow beyond that still fails', () => {
  const slowRun = timedFiles('frontend', 25, 1.5)
  const withinScaled = { ...slowRun[0], file: 'frontend/src/near.test.tsx', seconds: 14 }
  const beyondScaled = { ...slowRun[0], file: 'frontend/src/far.test.tsx', seconds: 16 }

  const result = evaluate([...slowRun, withinScaled, beyondScaled], {}, SCALED_BUDGETS, [])
  assert.equal(result.runSpeed.frontend, 1.5)
  assert.deepEqual(result.violations, [
    "frontend/src/far.test.tsx: 16.00 s over the component budget of 10 s × 1.50 for this run's speed",
  ])
})

test('a fast run never tightens a budget, and a package with few timed files is not scaled', () => {
  const at = { ...timedFiles('frontend', 1, 0)[0], file: 'frontend/src/at.test.tsx', seconds: 9.9 }
  const fastRun = evaluate([...timedFiles('frontend', 25, 0.5), at], {}, SCALED_BUDGETS, [])
  assert.equal(fastRun.runSpeed.frontend, 1)
  assert.deepEqual(fastRun.violations, [])

  const over = { ...at, file: 'frontend/src/over.test.tsx', seconds: 11 }
  const fewFiles = evaluate([...timedFiles('frontend', 18, 3), over], {}, SCALED_BUDGETS, [])
  assert.equal(fewFiles.runSpeed.frontend, undefined)
  assert.deepEqual(fewFiles.violations, [
    'frontend/src/over.test.tsx: 11.00 s over the component budget of 10 s',
  ])
})

test('a package with reference times is judged by the same files, whatever else it runs', () => {
  const slowRun = timedFiles('frontend', 25, 3)
  // Each file took a different time in the reference run, and this run doubles them all.
  const reference = {
    frontend: Object.fromEntries(slowRun.map(({ file }, index) => [file, 1 + index / 10])),
  }
  const files = slowRun.map((file) => ({ ...file, seconds: reference.frontend[file.file] * 2 }))
  const quick = timedFiles('frontend', 200, 0.06).map((file) => ({
    ...file,
    file: file.file.replace('/f', '/new'),
  }))
  const factor = (given) => evaluate(given, {}, SCALED_BUDGETS, [], reference).runSpeed.frontend

  assert.equal(factor(files), 2)
  assert.equal(factor([...files, ...quick]), 2)
  assert.equal(factor(files.slice(5)), 2)
  // Too few of its reference files, or none slower than there.
  assert.equal(factor([...files.slice(6), ...quick]), undefined)
  const notices = (given) => evaluate(given, {}, SCALED_BUDGETS, [], reference).notices
  assert.deepEqual(notices(files), [])
  assert.match(notices(files.slice(6))[0], /^frontend: too few of its files are in reference\.json/)
  assert.equal(factor(files.map((file) => ({ ...file, seconds: 0.1 }))), 1)
})

test('the report judges the frontend by the checked-in reference, or the one it is given', (t) => {
  const names = Array.from({ length: 25 }, (_, index) => `src/f${index}.test.tsx`)
  const paths = writeInputs(t, {
    'vitest.json': vitestReport(names.map((name) => [`frontend/${name}`, 30])),
    'projects.json': names.map((file) => ({ file, projectName: 'component' })),
    'reference.json': { frontend: Object.fromEntries(names.map((n) => [`frontend/${n}`, 10])) },
  })
  const report = (...more) =>
    run([
      ...['--vitest', `frontend=${paths['vitest.json']}`],
      ...['--vitest-projects', `frontend=${paths['projects.json']}`],
      ...more,
    ])

  const given = report('--reference', paths['reference.json'])
  assert.equal(given.failed, false)
  assert.match(given.text, /\| frontend \| 3\.00 \|/)
  // The checked-in reference names none of these files.
  assert.equal(report().failed, true)
})

test('a new reference keeps the budgets as strict, and takes in new files', () => {
  const files = timedFiles('frontend', 25, 1)
  const reference = { frontend: Object.fromEntries(files.map(({ file }) => [file, 1])) }
  const at = (speed) => [
    ...files.map((file) => ({ ...file, seconds: speed })),
    { ...files[0], file: 'frontend/src/new.test.tsx', seconds: 4 * speed },
    { ...files[0], file: 'frontend/src/quick.test.tsx', seconds: 0.05 * speed },
    { ...files[0], package: 'intake-server', file: 'intake-server/src/a.test.ts' },
  ]
  const { runSpeed } = SCALED_BUDGETS

  assert.deepEqual(nextReference('frontend', [at(0.5), at(0.8), at(3)], runSpeed, reference), {
    ...reference.frontend,
    'frontend/src/new.test.tsx': 4,
  })
  assert.throws(
    () => nextReference('frontend', [files.slice(6)], runSpeed, reference),
    /too few of frontend's reference files/,
  )

  // A file the runs lack is dropped once it is gone, but not while it only ran in another job.
  const wider = { frontend: { ...reference.frontend, 'frontend/src/other.test.ts': 1 } }
  const refresh = (exists) => nextReference('frontend', [files], runSpeed, wider, exists)
  assert.deepEqual(
    refresh(() => false),
    reference.frontend,
  )
  assert.throws(
    () => refresh(() => true),
    /no run has 1 reference files, such as .*other\.test\.ts/,
  )
})

test('the checked-in frontend reference still names enough files of both its jobs', () => {
  const { frontend } = JSON.parse(
    readFileSync(join(ROOT, 'tooling/test-budgets/reference.json'), 'utf8'),
  )
  const present = Object.keys(frontend).filter((file) => existsSync(join(ROOT, file)))
  const inComponentJob = present.filter((file) => /(?<!\.feature)\.test\.tsx$/.test(file))
  // Under `minimumFiles` a job is not scaled at all; refresh the reference well before that.
  assert.ok(inComponentJob.length >= 100, `${inComponentJob.length} component files`)
  assert.ok(present.length - inComponentJob.length >= 24, `${present.length} files in all`)
})

test('an elapsed gate that is a plain number is not scaled by the run speed', () => {
  const result = evaluate(
    timedFiles('frontend', 25, 2),
    { 'frontend component': 150 },
    SCALED_BUDGETS,
    [],
  )
  assert.equal(result.runSpeed.frontend, 2)
  assert.deepEqual(result.violations, [
    'frontend component: 150.00 s elapsed over its gate of 100 s',
  ])
})

const CHECKED_IN = Object.fromEntries(
  ['allow', 'budgets', 'reference'].map((name) => [
    name,
    JSON.parse(readFileSync(join(ROOT, `tooling/test-budgets/${name}.json`), 'utf8')),
  ]),
)

const FRONTEND_PROJECT = [
  [/\.feature\.test\.tsx$/, 'feature'],
  [/\.test\.tsx$/, 'component'],
  [/\.dom\.test\.ts$/, 'unit-dom'],
  [/\.policy\.test\.ts$/, 'policy'],
  [/\.test\.ts$/, 'unit'],
]

/** The Frontend other job's reference files, each `speed` times slower than its reference time. */
function frontendOtherFiles(speed) {
  return Object.entries(CHECKED_IN.reference.frontend)
    .map(([file, seconds]) => {
      const [, project] = FRONTEND_PROJECT.find(([pattern]) => pattern.test(file))
      const kind = project === 'unit-dom' ? 'unit' : project
      return { file, package: 'frontend', project, kind, seconds: seconds * speed, tests: [] }
    })
    .filter((file) => file.project !== 'component')
}

// What CI runs of the same tests took on 24 December 2026, by the run's speed factor.
const FRONTEND_RUNS = {
  1.74: { 'frontend unit': 9.9, 'frontend unit-dom': 41.3, 'frontend policy': 5.1 },
  2.72: { 'frontend unit': 14.3, 'frontend unit-dom': 61.2, 'frontend policy': 8 },
}

function slowed(elapsed, times) {
  return Object.fromEntries(Object.entries(elapsed).map(([gate, s]) => [gate, s * times]))
}

function judgeFrontend(files, elapsed) {
  return evaluate(files, elapsed, CHECKED_IN.budgets, CHECKED_IN.allow, CHECKED_IN.reference)
}

test('no enforced frontend gate fails for the runner’s speed alone', () => {
  for (const [speed, elapsed] of Object.entries(FRONTEND_RUNS)) {
    const result = judgeFrontend(frontendOtherFiles(Number(speed)), elapsed)
    assert.equal(result.runSpeed.frontend.toFixed(2), speed)
    assert.deepEqual(result.violations, [])
  }
})

test('a frontend project that is really slower fails its gate, on a normal runner and a slow one', () => {
  for (const [speed, elapsed] of Object.entries(FRONTEND_RUNS)) {
    const files = frontendOtherFiles(Number(speed))
    for (const project of ['unit', 'unit-dom', 'policy']) {
      const gate = `frontend ${project}`
      const slowGate = { ...elapsed, [gate]: elapsed[gate] * 2.5 }
      const slowFiles = files.map((file) =>
        file.project === project ? { ...file, seconds: file.seconds * 2.5 } : file,
      )
      const failedGates = (given) =>
        judgeFrontend(given, slowGate).violations.filter((line) => line.includes(' s elapsed '))
      for (const given of [slowFiles, files]) {
        // Its cases, or only its import and setup, which no file's time includes.
        assert.equal(failedGates(given).length, 1, `${gate} at ${speed}`)
        assert.ok(failedGates(given)[0].startsWith(`${gate}: `))
      }
    }
  }
})

test('one frontend file that is really slower fails on a normal runner', () => {
  const files = frontendOtherFiles(1.74)
  const slow = files.find((file) => file.project === 'unit')
  const result = judgeFrontend(
    files.map((file) => (file === slow ? { ...file, seconds: 6 } : file)),
    FRONTEND_RUNS[1.74],
  )
  assert.deepEqual(result.violations, [
    `${slow.file}: 6.00 s over the unit budget of 2.6 s × 1.74 for this run's speed`,
  ])
})

test('every frontend file slower at once looks like a slow runner, until a gate’s ceiling', () => {
  const at = (times) =>
    judgeFrontend(frontendOtherFiles(1.74 * times), slowed(FRONTEND_RUNS[1.74], times))
  const failedGates = (times) => at(times).violations.filter((line) => line.includes(' s elapsed '))

  assert.deepEqual(failedGates(1.5), [])
  assert.deepEqual(failedGates(4), [
    'frontend unit: 39.60 s elapsed over its ceiling of 36 s',
    'frontend unit-dom: 165.20 s elapsed over its ceiling of 102 s',
    'frontend policy: 20.40 s elapsed over its ceiling of 18 s',
  ])
})

test('a scaled gate falls back to its ceiling, and says so, when the run’s speed is unknown', () => {
  const few = frontendOtherFiles(1).slice(0, 5)
  const judge = (seconds) => judgeFrontend(few, { 'frontend unit-dom': seconds })
  assert.deepEqual(judge(61).violations, [])
  assert.ok(
    judge(61).notices.includes(
      "frontend unit-dom: this run's speed is unknown, so only its ceiling of 102 s applies",
    ),
  )
  assert.deepEqual(judge(103).violations, [
    'frontend unit-dom: 103.00 s elapsed over its ceiling of 102 s',
  ])
})

test('the intake unit run’s gate scales with its own files’ speed', () => {
  const { referenceMedianSeconds } = CHECKED_IN.budgets.runSpeed
  const judge = (speed, seconds) => {
    const files = Array.from({ length: 25 }, (_, index) => ({
      file: `intake-server/src/f${index}.test.ts`,
      package: 'intake-server',
      kind: 'unit',
      seconds: referenceMedianSeconds['intake-server'] * speed,
      tests: [],
    }))
    return evaluate(files, { 'intake-server test:unit': seconds }, CHECKED_IN.budgets, [])
  }
  // The slowest CI run measured, and the same time on a runner of normal speed.
  assert.deepEqual(judge(1.54, 551).violations, [])
  assert.deepEqual(judge(1, 551).violations, [
    "intake-server test:unit: 551.00 s elapsed over its gate of 500 s × 1.00 for this run's speed",
  ])
  assert.deepEqual(judge(3, 801).violations, [
    'intake-server test:unit: 801.00 s elapsed over its ceiling of 800 s',
  ])
})

test('the summary shows the gate a run was held to', (t) => {
  const paths = writeInputs(t, {
    'vitest.json': vitestReport(frontendOtherFiles(2).map(({ file, seconds }) => [file, seconds])),
    'projects.json': frontendOtherFiles(2).map(({ file, project }) => ({
      file: file.replace('frontend/', ''),
      projectName: project,
    })),
  })
  const { text } = run([
    ...['--vitest', `frontend=${paths['vitest.json']}`],
    ...['--vitest-projects', `frontend=${paths['projects.json']}`],
    ...['--elapsed', 'frontend unit-dom=50', '--elapsed', 'frontend feature=90'],
  ])
  assert.match(text, /\| frontend unit-dom \| 50\.00 \| 68\.00 \|/)
  assert.match(text, /\| frontend feature \| 90\.00 \| 107\.00 \|/)
})

test('the checked-in budgets scale by unit files alone in the intake server, so its slow tiers cannot loosen them', () => {
  const budgets = JSON.parse(readFileSync(join(ROOT, 'tooling/test-budgets/budgets.json'), 'utf8'))
  const { referenceMedianSeconds } = budgets.runSpeed
  assert.deepEqual(Object.keys(referenceMedianSeconds), ['intake-server'])

  const slowIntegration = Array.from({ length: 40 }, (_, index) => ({
    file: `intake-server/tests/a/f${index}.integration.test.ts`,
    package: 'intake-server',
    kind: 'integration',
    seconds: 5,
    tests: [],
  }))
  const unit = {
    file: 'intake-server/src/slow.test.ts',
    package: 'intake-server',
    kind: 'unit',
    seconds: 3.1,
    tests: [],
  }
  const result = evaluate([...slowIntegration, unit], {}, budgets, [])
  assert.equal(result.runSpeed['intake-server'], undefined)
  assert.deepEqual(result.violations, [
    'intake-server/src/slow.test.ts: 3.10 s over the unit budget of 2.6 s',
  ])

  const slowUnits = Array.from({ length: 25 }, (_, index) => ({
    ...unit,
    file: `intake-server/src/f${index}.test.ts`,
    seconds: referenceMedianSeconds['intake-server'] * 1.5,
  }))
  const beyond = { ...unit, file: 'intake-server/src/beyond.test.ts', seconds: 4 }
  const slowRun = evaluate([...slowIntegration, ...slowUnits, unit, beyond], {}, budgets, [])
  assert.equal(slowRun.runSpeed['intake-server'].toFixed(2), '1.50')
  assert.deepEqual(slowRun.violations, [
    "intake-server/src/beyond.test.ts: 4.00 s over the unit budget of 2.6 s × 1.50 for this run's speed",
  ])

  const reference = JSON.parse(
    readFileSync(join(ROOT, 'tooling/test-budgets/reference.json'), 'utf8'),
  )
  const slowFrontend = Object.entries(reference.frontend).map(([file, seconds]) => ({
    ...unit,
    file,
    package: 'frontend',
    seconds: seconds * 1.5,
  }))
  const scaled = evaluate(slowFrontend, {}, budgets, [], reference)
  assert.equal(scaled.runSpeed.frontend.toFixed(2), '1.50')
})

test('intake budgets follow the suffix in both roots', () => {
  for (const root of ['src', 'tests']) {
    for (const [suffix, kind] of [
      ['', 'unit'],
      ['.policy', 'policy'],
      ['.integration', 'integration'],
      ['.functional', 'functional'],
      ['.functional.serial', 'functional'],
    ]) {
      assert.equal(nodeTestKind('intake-server/' + root + '/a/x' + suffix + '.test.ts'), kind)
    }
  }
})

/** A Vitest JSON report of one-case files, each `[repository path, seconds]`. */
function vitestReport(files) {
  return {
    testResults: files.map(([path, seconds]) => ({
      name: `${ROOT}/${path}`,
      startTime: 1000,
      endTime: 1000 + seconds * 1000,
      assertionResults: [{ fullName: 'a case', duration: seconds * 1000 }],
    })),
  }
}

function junitReport(files) {
  const cases = files.map(
    ([path, seconds]) =>
      `<testcase name="a case" time="${seconds.toFixed(6)}" classname="test" file="${ROOT}/${path}"/>`,
  )
  return `<testsuites>\n${cases.join('\n')}\n</testsuites>\n`
}

/** Writes each named input into a directory of its own and returns their paths by name. */
function writeInputs(t, inputs) {
  const directory = mkdtempSync(join(tmpdir(), 'test-budgets-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const paths = { 'allow.json': join(directory, 'allow.json') }
  writeFileSync(paths['allow.json'], '[]')
  for (const [name, content] of Object.entries(inputs)) {
    paths[name] = join(directory, name)
    writeFileSync(paths[name], typeof content === 'string' ? content : JSON.stringify(content))
  }
  return paths
}

const KEPT_FILE = 'src/owned.test.ts'
const VITEST_FILE = 'src/profile.test.ts'

// As `node tooling/test-placement/node-collection.cjs --write` lists two packages.
const COLLECTION = [
  { package: 'test-kit', file: VITEST_FILE, runner: 'vitest', project: 'unit' },
  { package: 'test-kit', file: KEPT_FILE, runner: 'node:test', project: null },
  {
    package: 'media-decoder',
    file: 'src/decode.test.ts',
    runner: 'vitest',
    project: 'unit',
  },
]

const TEST_KIT_VITEST = vitestReport([[`test-kit/${VITEST_FILE}`, 0.1]])
const TEST_KIT_JUNIT = junitReport([[`test-kit/${KEPT_FILE}`, 0.1]])
const MEDIA_VITEST = vitestReport([['media-decoder/src/decode.test.ts', 0.1]])

test("a Node package's Vitest file takes its kind from its name, as its JUnit rows do", () => {
  const report = vitestReport([
    ['test-kit/src/owned.test.ts', 0.1],
    ['test-kit/src/io.integration.test.ts', 0.2],
    ['intake-server/src/agents/child.integration.test.ts', 0.3],
  ])
  assert.deepEqual(
    readVitest(report, 'test-kit').map((file) => [file.file, file.package, file.kind]),
    [
      ['test-kit/src/owned.test.ts', 'test-kit', 'unit'],
      ['test-kit/src/io.integration.test.ts', 'test-kit', 'integration'],
      ['intake-server/src/agents/child.integration.test.ts', 'test-kit', 'integration'],
    ],
  )
})

test("with several Vitest reports, a file over budget fails under its own package's gate only", (t) => {
  const paths = writeInputs(t, {
    'test-kit.json': vitestReport([['test-kit/src/slow.test.ts', 3]]),
    'media-decoder.json': vitestReport([['media-decoder/src/slow.test.ts', 3]]),
    'budgets.json': {
      ...NO_BUDGETS,
      perFileSeconds: { unit: 1 },
      enforced: ['file:test-kit:unit'],
    },
  })
  const result = run([
    '--vitest',
    `test-kit=${paths['test-kit.json']}`,
    '--vitest',
    `media-decoder=${paths['media-decoder.json']}`,
    '--budgets',
    paths['budgets.json'],
    '--allow',
    paths['allow.json'],
  ])
  assert.equal(result.failed, true)
  assert.match(
    result.text,
    /Over budget \(fails\):\n\n- test-kit\/src\/slow\.test\.ts: 3\.00 s over the unit budget of 1 s\n/,
  )
  assert.match(
    result.text,
    /Over budget \(not failing\):\n\n- media-decoder\/src\/slow\.test\.ts: .* \(report only\)/,
  )
  assert.deepEqual(
    result.data.files.map((file) => [file.package, file.runner]),
    [
      ['test-kit', 'vitest'],
      ['media-decoder', 'vitest'],
    ],
  )
})

function reconcile(t, inputs, reports) {
  const paths = writeInputs(t, { 'collection.json': COLLECTION, ...inputs })
  return run([
    ...reports.flatMap(([flag, packageName, name]) => [
      flag,
      `${packageName}=${paths[name] ?? join(tmpdir(), `absent-${process.pid}-${name}`)}`,
    ]),
    '--collection',
    paths['collection.json'],
    '--package',
    'test-kit',
    '--package',
    'media-decoder',
    '--allow',
    paths['allow.json'],
  ])
}

const ALL_REPORTS = {
  'test-kit.json': TEST_KIT_VITEST,
  'test-kit.xml': TEST_KIT_JUNIT,
  'media-decoder.json': MEDIA_VITEST,
}

test('every collected file of a covered package with a row in its own runner’s report passes', (t) => {
  const result = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--junit', 'test-kit', 'test-kit.xml'],
    ['--vitest', 'media-decoder', 'media-decoder.json'],
  ])
  assert.equal(result.failed, false, result.text)
  assert.doesNotMatch(result.text, /Not in the reports/)
  assert.deepEqual(result.data.unreported, [])
})

test('a covered package with no report fails, though nothing ran over budget', (t) => {
  const notGiven = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--junit', 'test-kit', 'test-kit.xml'],
  ])
  assert.equal(notGiven.failed, true)
  assert.match(notGiven.text, /- media-decoder: no Vitest report, for 1 collected file\n/)

  const notWritten = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--junit', 'test-kit', 'test-kit.xml'],
    ['--vitest', 'media-decoder', 'never-written.json'],
  ])
  assert.equal(notWritten.failed, true)
  assert.match(notWritten.text, /- media-decoder: no Vitest report, for 1 collected file\n/)
  assert.match(notWritten.text, /Missing report: /)
})

test('a kept node:test file with no row fails by name, though the package’s Vitest report is there', (t) => {
  const noJunit = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--vitest', 'media-decoder', 'media-decoder.json'],
  ])
  assert.equal(noJunit.failed, true)
  assert.match(noJunit.text, /- test-kit: no node:test JUnit report, for 1 collected file\n/)

  const otherRowsOnly = reconcile(
    t,
    {
      ...ALL_REPORTS,
      'test-kit.xml': junitReport([['test-kit/src/helpers.test.ts', 0.1]]),
    },
    [
      ['--vitest', 'test-kit', 'test-kit.json'],
      ['--junit', 'test-kit', 'test-kit.xml'],
      ['--vitest', 'media-decoder', 'media-decoder.json'],
    ],
  )
  assert.equal(otherRowsOnly.failed, true)
  assert.match(
    otherRowsOnly.text,
    /Not in the reports \(fails\):\n\n- test-kit\/src\/owned\.test\.ts: no row in test-kit’s node:test JUnit report\n/,
  )
  assert.deepEqual(otherRowsOnly.data.unreported, [
    'test-kit/src/owned.test.ts: no row in test-kit’s node:test JUnit report',
  ])
})

test('a row in the other runner’s report, or under another package’s label, does not count', (t) => {
  const wrongRunner = reconcile(
    t,
    {
      ...ALL_REPORTS,
      // The kept file's row sits in the Vitest report, and the Vitest file's in the JUnit.
      'test-kit.json': vitestReport([[`test-kit/${KEPT_FILE}`, 0.1]]),
      'test-kit.xml': junitReport([[`test-kit/${VITEST_FILE}`, 0.1]]),
    },
    [
      ['--vitest', 'test-kit', 'test-kit.json'],
      ['--junit', 'test-kit', 'test-kit.xml'],
      ['--vitest', 'media-decoder', 'media-decoder.json'],
    ],
  )
  assert.deepEqual(wrongRunner.data.unreported, [
    'test-kit/src/profile.test.ts: no row in test-kit’s Vitest report',
    'test-kit/src/owned.test.ts: no row in test-kit’s node:test JUnit report',
  ])

  const wrongLabel = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--junit', 'test-kit', 'test-kit.xml'],
    ['--vitest', 'test-kit', 'media-decoder.json'],
  ])
  assert.deepEqual(wrongLabel.data.unreported, [
    'media-decoder: no Vitest report, for 1 collected file',
  ])
})

test('reconciliation needs the collection list and the packages it covers, and a covered package needs files', (t) => {
  assert.throws(() => run(['--package', 'test-kit']), /--package needs --collection/)
  const paths = writeInputs(t, { 'collection.json': COLLECTION })
  assert.throws(
    () => run(['--collection', paths['collection.json']]),
    /--collection needs --package/,
  )
  const unknown = run(['--collection', paths['collection.json'], '--package', 'contracts'])
  assert.equal(unknown.failed, true)
  assert.match(unknown.text, /- contracts: no file in the collection list\n/)
})

test('the frontend still takes its kinds from its projects and scales, and a Node package under Vitest does not scale', (t) => {
  const paths = writeInputs(t, { 'vitest.json': VITEST, 'projects.json': VITEST_PROJECTS })
  const result = run([
    '--vitest',
    `frontend=${paths['vitest.json']}`,
    '--vitest-projects',
    `frontend=${paths['projects.json']}`,
    '--allow',
    paths['allow.json'],
  ])
  assert.deepEqual(
    result.data.files.map((file) => [file.file, file.package, file.project, file.kind]),
    [
      ['frontend/src/lifecycle/write-gate.dom.test.ts', 'frontend', 'unit-dom', 'unit'],
      ['frontend/src/App.feature.test.tsx', 'frontend', 'feature', 'feature'],
    ],
  )
  assert.equal(result.failed, true)
  assert.match(result.text, /App\.feature\.test\.tsx > renders the app: 16\.00 s over the feature/)

  const budgets = JSON.parse(readFileSync(join(ROOT, 'tooling/test-budgets/budgets.json'), 'utf8'))
  const slowRun = Array.from({ length: 25 }, (_, index) => [`test-kit/src/f${index}.test.ts`, 2])
  const files = readVitest(vitestReport([...slowRun, ['test-kit/src/slow.test.ts', 3]]), 'test-kit')
  const evaluated = evaluate(files, {}, budgets, [])
  assert.deepEqual(evaluated.runSpeed, {})
  assert.deepEqual(evaluated.violations, [
    'test-kit/src/slow.test.ts: 3.00 s over the unit budget of 2.6 s',
  ])
})
