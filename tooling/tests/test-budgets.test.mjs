import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { evaluate, nodeTestKind, readJunit, readVitest, run } = require('../test-budgets/report.cjs')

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
      endTime: 14000,
      assertionResults: [
        { fullName: 'renders the app', duration: 9000 },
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
  assert.equal(nodeTestKind('contracts/tests/contract/local/schemas.test.ts'), 'contract')
  assert.equal(nodeTestKind('intake-server/tests/pg/capture.test.ts'), 'unclassified')
  assert.equal(nodeTestKind('intake-server/tests/unit/local/capture.test.ts'), 'unclassified')
  assert.equal(
    nodeTestKind('intake-server/tests/capture/capture.integration.test.ts'),
    'integration',
  )
})

test('Vitest files take their kind from their project', () => {
  const files = readVitest(VITEST, VITEST_PROJECTS)
  assert.deepEqual(
    files.map((file) => [file.file, file.kind, file.seconds]),
    [
      ['frontend/src/lifecycle/write-gate.dom.test.ts', 'unit', 0.05],
      ['frontend/src/App.feature.test.tsx', 'feature', 12],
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
    assert.ok(budgets.elapsedSeconds[gate.slice('elapsed:'.length)] >= 10, gate)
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
  const files = readVitest(VITEST, VITEST_PROJECTS)
  const budgets = { ...NO_BUDGETS, perTestSeconds: { feature: 5 }, enforced: ['test:feature'] }
  const result = evaluate(files, {}, budgets, [])
  assert.deepEqual(result.violations, [
    'frontend/src/App.feature.test.tsx > renders the app: 9.00 s over the feature per-test budget of 5 s',
  ])
})

test('a slow import passes its file budget but fails its project’s elapsed gate', () => {
  // The file's cases take 50 ms; the project run took 9 s because the import was slow.
  const files = readVitest(VITEST, VITEST_PROJECTS).filter((file) => file.kind === 'unit')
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

test('a Vitest report without its project list is refused', () => {
  assert.throws(() => run(['--vitest', 'report.json']), /--vitest needs --vitest-projects/)
})

const {
  RUNS,
  mergeReports,
  planRuns,
  projectArguments,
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
})

test('every Vitest project is in exactly one CI run', () => {
  assert.deepEqual(RUNS.flat().sort(), [...PROJECTS].sort())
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
    const result = run(['--junit', `intake-server=${junit}`, '--title', 'Intake PostgreSQL speed'])
    assert.match(result.text, /^## Intake PostgreSQL speed$/m)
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
  elapsedSeconds: { 'frontend component and feature': 100 },
  enforced: ['file:frontend:component', 'elapsed:frontend component and feature'],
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

test('an elapsed gate is not scaled by the run speed', () => {
  const result = evaluate(
    timedFiles('frontend', 25, 2),
    { 'frontend component and feature': 150 },
    SCALED_BUDGETS,
    [],
  )
  assert.equal(result.runSpeed.frontend, 2)
  assert.deepEqual(result.violations, [
    'frontend component and feature: 150.00 s elapsed over its gate of 100 s',
  ])
})

test('the checked-in budgets scale only the frontend, so node:test timings cannot loosen a unit budget', () => {
  const budgets = JSON.parse(readFileSync(join(ROOT, 'tooling/test-budgets/budgets.json'), 'utf8'))
  assert.deepEqual(Object.keys(budgets.runSpeed.referenceMedianSeconds), ['frontend'])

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

  const slowFrontend = timedFiles('frontend', 25, 0.582 * 1.5)
  assert.equal(evaluate(slowFrontend, {}, budgets, []).runSpeed.frontend.toFixed(2), '1.50')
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
