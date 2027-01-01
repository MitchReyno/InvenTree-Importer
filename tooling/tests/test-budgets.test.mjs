import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { SUITES, evaluate, run } = require('../test-budgets/report.cjs')
const {
  measure,
  nodeTestKind,
  parseArguments,
  readJunit,
  readVitest,
} = require('../test-budgets/timings.cjs')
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
    'elapsed:frontend component',
    'elapsed:frontend feature',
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

/**
 * Runs the report over a directory holding each named artifact's speed.json, laid out as
 * download-artifact@v7 does: a lone artifact's files get no directory of their own.
 */
function reportOn(t, artifacts, { suites = ['frontend'], ...inputs } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'test-speed-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const alone = Object.keys(artifacts).length === 1
  for (const [artifact, timings] of Object.entries(artifacts)) {
    const own = alone ? directory : join(directory, artifact)
    mkdirSync(own, { recursive: true })
    const empty = { artifact, files: [], elapsed: {}, missing: [], unreported: [] }
    writeFileSync(
      join(own, 'speed.json'),
      typeof timings === 'string' ? timings : JSON.stringify({ ...empty, ...timings }),
    )
  }
  const given = { budgets: NO_BUDGETS, allow: [], reference: {}, ...inputs }
  const flags = Object.entries(given).flatMap(([name, value]) => {
    const path = join(directory, `${name}.json`)
    writeFileSync(path, JSON.stringify(value))
    return [`--${name}`, path]
  })
  return run([directory, ...suites.flatMap((suite) => ['--suite', suite]), ...flags])
}

test('one report covers every job, and one job over budget hides no other', (t) => {
  const slow = (pkg, name) => ({
    file: `${pkg}/src/${name}.test.ts`,
    package: pkg,
    kind: 'unit',
    seconds: 3,
    tests: [{ name: 'a case', seconds: 3 }],
  })
  const artifacts = {
    'test-speed-frontend': { files: [slow('frontend', 'a')], elapsed: { 'frontend unit': 40 } },
    'test-speed-frontend-component': { files: [{ ...slow('frontend', 'b'), kind: 'component' }] },
    'test-speed-intake-packages': { files: [slow('contracts', 'c')] },
    'test-speed-intake-unit': { files: [slow('intake-server', 'd')] },
    'test-speed-intake-policy': { files: [{ ...slow('intake-server', 'e'), kind: 'policy' }] },
    'test-speed-intake-pg': { files: [{ ...slow('intake-server', 'f'), kind: 'integration' }] },
    'test-speed-intake-functional': {
      files: [{ ...slow('intake-server', 'g'), kind: 'functional' }],
    },
  }
  const suites = ['frontend', 'intake']
  const met = reportOn(t, artifacts, { suites })
  assert.deepEqual([met.violations, met.absent], [[], []])
  assert.match(met.text, /^## Test speed\n\nEvery enforced budget was met\.\n/)
  assert.deepEqual(
    [...met.text.matchAll(/^### (.+)$/gm)].map(([, job]) => job),
    suites.flatMap((suite) => Object.values(SUITES[suite])),
  )

  const over = reportOn(t, artifacts, {
    suites,
    budgets: {
      ...NO_BUDGETS,
      perFileSeconds: { unit: 1 },
      elapsedSeconds: { 'frontend unit': 26 },
      enforced: ['file:frontend:unit', 'file:intake-server:unit', 'elapsed:frontend unit'],
    },
  })
  assert.deepEqual(over.violations, [
    'frontend/src/a.test.ts: 3.00 s over the unit budget of 1 s',
    'frontend unit: 40.00 s elapsed over its gate of 26 s',
    'intake-server/src/d.test.ts: 3.00 s over the unit budget of 1 s',
  ])
  assert.match(over.text, /^\*\*3 over an enforced budget\.\*\*$/m)
  assert.match(over.text, /Over budget \(not failing\):\n\n- contracts\/src\/c\.test\.ts/)
  assert.equal([...over.text.matchAll(/^### /gm)].length, 7)
})

test('timings a selected job did not leave are named and fail, and the rest is still reported', (t) => {
  const unit = { files: readVitest(VITEST, 'frontend', VITEST_PROJECTS) }
  const result = reportOn(t, { 'test-speed-frontend': { ...unit, missing: ['reports/a.json'] } })
  assert.deepEqual(result.absent, [
    'Frontend other: no report for `reports/a.json`',
    'Frontend component: no timings could be read; see that job for why',
  ])
  assert.deepEqual(result.violations, [])
  assert.match(result.text, /^\*\*2 with no timings\.\*\*$/m)
  assert.match(result.text, /^### Frontend other$/m)
  assert.match(result.text, /App\.feature\.test\.tsx/)
})

test('timings cut short, or none at all, leave the other jobs reported', (t) => {
  const files = readVitest(VITEST, 'frontend', VITEST_PROJECTS)
  const cut = reportOn(t, {
    'test-speed-frontend': { files },
    'test-speed-frontend-component': '{"artifact": "test-speed-fr',
  })
  assert.deepEqual(cut.absent, [
    'Frontend component: no timings could be read; see that job for why',
  ])
  assert.match(cut.text, /^### Frontend other$/m)
  const nothing = run([join(tmpdir(), `no-download-${process.pid}`), '--suite', 'frontend'])
  assert.equal(nothing.absent.length, 2)
})

test('each job is scaled by its own runner’s speed', (t) => {
  const names = Array.from({ length: 25 }, (_, index) => `frontend/src/f${index}.test.tsx`)
  const at = (seconds) => ({
    files: names.map((file) => ({
      file,
      package: 'frontend',
      kind: 'component',
      seconds,
      tests: [],
    })),
  })
  const { violations, text } = reportOn(
    t,
    { 'test-speed-frontend': at(1), 'test-speed-frontend-component': at(3) },
    {
      budgets: SCALED_BUDGETS,
      reference: { 'frontend component': Object.fromEntries(names.map((n) => [n, 1])) },
    },
  )
  assert.deepEqual(violations, [])
  assert.match(text, /### Frontend other[^]*\| frontend \| 1\.00 \|[^]*### Frontend component/)
  assert.match(text, /### Frontend component[^]*\| frontend \| 3\.00 \|/)
})

test('the report needs a suite it knows', () => {
  assert.throws(() => run(['reports']), /usage: report\.cjs/)
  assert.throws(() => run(['reports', '--suite', 'backend']), /unknown suite: backend/)
  assert.throws(() => run(['reports', '--suite', 'intake', '--title', 'x']), /unknown argument/)
})

test('the report expects the artifacts the workflows upload, no more and no fewer', () => {
  const uploads = (file) =>
    [
      ...readFileSync(join(ROOT, '.github/workflows', file), 'utf8').matchAll(
        /name: (test-speed-[\w-]+)$/gm,
      ),
    ].map(([, name]) => name)
  assert.deepEqual(
    [...uploads('test.yml'), ...uploads('intake-tests.yml')].sort(),
    Object.values(SUITES).flatMap(Object.keys).sort(),
  )
})

test('a Vitest report without its package, or a frontend one without its project list, is refused', () => {
  assert.throws(
    () => parseArguments(['speed.json', '--vitest', 'report.json']),
    /--vitest needs <package>=<report\.json>/,
  )
  assert.throws(
    () => parseArguments(['speed.json', '--vitest-projects', 'list.json']),
    /--vitest-projects needs <package>=<list\.json>/,
  )
  assert.throws(
    () => parseArguments(['speed.json', '--artifact', 'a', '--vitest', 'frontend=report.json']),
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
  timeProjects,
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

test('a shard is passed to Vitest, and one that does not exist is refused', () => {
  assert.equal(projectArguments(['component'], 'r.json', '2/2').at(-1), '--shard=2/2')
  assert.ok(!projectArguments(['component'], 'r.json').join(' ').includes('--shard'))
  const shardOf = (...given) =>
    parseCli(['out', 'list.json', '--only', 'component', ...given]).shard
  assert.equal(shardOf('--shard', '1/2'), '1/2')
  assert.equal(shardOf(), null)
  for (const given of [[], ['2'], ['0/2'], ['3/2'], ['1/2x'], ['--only']]) {
    assert.throws(() => shardOf('--shard', ...given), /--shard needs <index>\/<count>/)
  }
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

/** What timings.cjs reads for these flags. */
function timingsOf(flags) {
  return measure(parseArguments(['speed.json', '--artifact', 'test-speed-a', ...flags]))
}

test('a run split into shards takes their times together, and fails when one of them did', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'shards-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const shard = (name, elapsed, failed) => {
    const path = join(directory, name)
    writeFileSync(path, JSON.stringify({ elapsed, failed }))
    return ['--elapsed-file', path]
  }
  const first = shard('1.json', { a: 100.5 }, [])
  const second = shard('2.json', { a: 90, b: 7 }, ['a'])
  const joined = timingsOf([...first, ...second])
  assert.deepEqual([joined.elapsed, joined.failedRuns], [{ a: 190.5, b: 7 }, ['a']])
  assert.deepEqual(joined.missing, [])
  // A shard that left no time is named, so its half is not read as a quick run.
  const lone = timingsOf([...first, '--elapsed-file', '/nonexistent/shard-2/elapsed.json'])
  assert.deepEqual([lone.elapsed, lone.missing], [{ a: 100.5 }, ['shard-2/elapsed.json']])
  assert.deepEqual(timingsOf([]).elapsed, {})
})

test('a missing report is named without the runner’s path, and is not a file that did not run', () => {
  const { files, missing, unreported } = timingsOf([
    ...['--junit', 'intake-server=/nonexistent/intake-shard-pg-2/junit.xml'],
    ...['--elapsed-file', '/nonexistent/test-reports/elapsed.json'],
  ])
  assert.deepEqual(missing, ['intake-shard-pg-2/junit.xml', 'test-reports/elapsed.json'])
  assert.deepEqual([files, unreported], [[], []])
})

test('a frontend project whose run ended without a report is named', (t) => {
  const paths = writeInputs(t, {
    'vitest.json': { testResults: [VITEST.testResults[1]] },
    'projects.json': [...VITEST_PROJECTS, { file: 'src/a.test.tsx', projectName: 'component' }],
    'elapsed.json': {
      elapsed: { 'frontend unit-dom': 3, 'frontend feature': 20 },
      failed: ['frontend unit-dom'],
    },
  })
  const { missing } = timingsOf([
    ...['--vitest', `frontend=${paths['vitest.json']}`],
    ...['--vitest-projects', `frontend=${paths['projects.json']}`],
    ...['--elapsed-file', paths['elapsed.json']],
  ])
  // The component project is another job's, so this one has no time for it.
  assert.deepEqual(missing, ['frontend unit-dom'])
})

test('the command writes every file and test, and fails only for a collected file with no row', (t) => {
  const paths = writeInputs(t, {
    'collection.json': COLLECTION,
    'test-kit.json': vitestReport([[`test-kit/${VITEST_FILE}`, 500]]),
    'elapsed.json': { elapsed: { 'test-kit test:unit': 900 }, failed: ['test-kit test:unit'] },
  })
  // As when a job failed before it made its report directory.
  const output = join(dirname(paths['elapsed.json']), 'reports/speed.json')
  const command = (...flags) =>
    spawnSync(
      process.execPath,
      [
        join(ROOT, 'tooling/test-budgets/timings.cjs'),
        output,
        '--artifact',
        'test-speed-a',
        ...flags,
      ],
      { encoding: 'utf8' },
    )
  const read = () => JSON.parse(readFileSync(output, 'utf8'))
  const reports = [
    ...['--vitest', `test-kit=${paths['test-kit.json']}`],
    ...['--elapsed-file', paths['elapsed.json']],
  ]
  const slow = command(...reports)
  assert.equal(slow.status, 0, slow.stderr)
  assert.equal(read().artifact, 'test-speed-a')
  assert.deepEqual(read().elapsed, { 'test-kit test:unit': 900 })
  assert.deepEqual(read().failedRuns, ['test-kit test:unit'])
  assert.deepEqual(read().files[0].tests, [{ name: 'a case', seconds: 500 }])

  const short = command(
    ...reports,
    '--collection',
    paths['collection.json'],
    '--package',
    'test-kit',
  )
  assert.equal(short.status, 1)
  assert.match(short.stderr, /not in the reports: test-kit: no node:test JUnit report/)
  assert.equal(read().unreported.length, 1)

  // When the step that writes the list fails, the timings are still kept.
  const unlisted = command(
    ...reports,
    '--collection',
    '/nonexistent/x/list.json',
    '--package',
    'test-kit',
  )
  assert.equal(unlisted.status, 1)
  assert.deepEqual(read().missing, ['x/list.json'])
  assert.equal(read().files.length, 1)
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
  runSpeed: { minimumFiles: 20, groups: { frontend: ['frontend component'] } },
}

/** A reference in which each of the files takes `seconds`. */
function referenceAt(seconds, files, group = 'frontend component') {
  return { [group]: Object.fromEntries(files.map(({ file }) => [file, seconds])) }
}

test('a run slower across the board scales file budgets, but a file slow beyond that still fails', () => {
  const slowRun = timedFiles('frontend', 25, 1.5)
  const withinScaled = { ...slowRun[0], file: 'frontend/src/near.test.tsx', seconds: 14 }
  const beyondScaled = { ...slowRun[0], file: 'frontend/src/far.test.tsx', seconds: 16 }

  const result = evaluate(
    [...slowRun, withinScaled, beyondScaled],
    {},
    SCALED_BUDGETS,
    [],
    referenceAt(1, slowRun),
  )
  assert.equal(result.runSpeed.frontend, 1.5)
  assert.deepEqual(result.violations, [
    "frontend/src/far.test.tsx: 16.00 s over the component budget of 10 s × 1.50 for this run's speed",
  ])
})

test('a fast run never tightens a budget, and a package with few timed files is not scaled', () => {
  const at = { ...timedFiles('frontend', 1, 0)[0], file: 'frontend/src/at.test.tsx', seconds: 9.9 }
  const timed = timedFiles('frontend', 25, 1)
  const judge = (files) => evaluate(files, {}, SCALED_BUDGETS, [], referenceAt(1, timed))
  const fastRun = judge([...timedFiles('frontend', 25, 0.5), at])
  assert.equal(fastRun.runSpeed.frontend, 0.5)
  assert.deepEqual(fastRun.violations, [])

  const over = { ...at, file: 'frontend/src/over.test.tsx', seconds: 11 }
  const fewFiles = judge([...timedFiles('frontend', 18, 3), over])
  assert.equal(fewFiles.runSpeed.frontend, undefined)
  assert.deepEqual(fewFiles.violations, [
    'frontend/src/over.test.tsx: 11.00 s over the component budget of 10 s',
  ])
})

test('a package is judged by its reference files alone, whatever else it runs', () => {
  const slowRun = timedFiles('frontend', 25, 3)
  // Each file took a different time in the reference run, and this run doubles them all.
  const times = Object.fromEntries(slowRun.map(({ file }, index) => [file, 1 + index / 10]))
  const reference = { 'frontend component': times }
  const files = slowRun.map((file) => ({ ...file, seconds: times[file.file] * 2 }))
  const quick = timedFiles('frontend', 200, 0.06).map((file) => ({
    ...file,
    file: file.file.replace('/f', '/new'),
  }))
  const factor = (given) => evaluate(given, {}, SCALED_BUDGETS, [], reference).runSpeed.frontend

  assert.equal(factor(files), 2)
  assert.equal(factor([...files, ...quick]), 2)
  assert.equal(factor(files.slice(5)), 2)
  // Nor do a few of its files that change speed on their own.
  const few = (times) =>
    files.map((file, index) => (index < 5 ? { ...file, seconds: file.seconds * times } : file))
  assert.deepEqual([factor(few(10)), factor(few(0.1))], [2, 2])
  // Too few of its reference files.
  assert.equal(factor([...files.slice(6), ...quick]), undefined)
  const notices = (given) => evaluate(given, {}, SCALED_BUDGETS, [], reference).notices
  assert.deepEqual(notices(files), [])
  assert.match(
    notices(files.slice(6))[0],
    /^frontend: too few files that finished are in reference\.json/,
  )
})

const GROUPED_BUDGETS = {
  ...NO_BUDGETS,
  perFileSeconds: { unit: 10 },
  elapsedSeconds: { 'a test:unit': { atReferenceSpeed: 100, ceiling: 300 } },
  enforced: ['file:a:unit', 'elapsed:a test:unit'],
  runSpeed: { minimumFiles: 5, groups: { a: ['a unit', 'b unit', 'c test:unit'] } },
}

test('a package is as slow as its slowest-changing group, so one slowed group loosens nothing', () => {
  const group = (pkg, seconds) =>
    timedFiles(pkg, 5, seconds).map((file) => ({ ...file, kind: 'unit' }))
  const reference = {
    ...referenceAt(1, group('a', 1), 'a unit'),
    ...referenceAt(1, group('b', 1), 'b unit'),
    'c test:unit': 2,
  }
  const judge = (a, b, c, seconds) =>
    evaluate(
      [...group('a', a), ...group('b', b)],
      { 'a test:unit': seconds, ...(c && { 'c test:unit': c }) },
      GROUPED_BUDGETS,
      [],
      reference,
    )

  // A slow runner slows all three, and the gate with them.
  assert.equal(judge(2, 2.1, 4.2, 199).runSpeed.a, 2)
  assert.deepEqual(judge(2, 2.1, 4.2, 199).violations, [])
  // A change that slows only the package's own files, or only another's, moves nothing.
  for (const [a, b, c] of [
    [2, 1, 2],
    [1, 2, 2],
    [2, 2, 2],
  ]) {
    assert.deepEqual(judge(a, b, c, 199).violations, [
      "a test:unit: 199.00 s elapsed over its gate of 100 s × 1.00 for this run's speed",
    ])
  }
  // A fast runner's gate is as much shorter.
  assert.equal(judge(0.5, 0.6, 1.2, 51).violations.length, 1)
  assert.deepEqual(judge(0.5, 0.6, 1.2, 49).violations, [])
  // A group this job did not run is left out.
  assert.equal(judge(2, 3, undefined, 1).runSpeed.a, 2)
  assert.deepEqual(judge(2, 3, 5, 1).speedGroups.a, {
    'a unit': 2,
    'b unit': 3,
    'c test:unit': 2.5,
  })
  // So is a whole run that failed, since one that ended early has a short time.
  const short = evaluate(group('a', 2), { 'c test:unit': 0.3 }, GROUPED_BUDGETS, [], reference, [
    'c test:unit',
  ])
  assert.equal(short.runSpeed.a, 2)
})

test('the report judges the frontend by the reference it is given', (t) => {
  const files = timedFiles('frontend', 25, 30)
  const reference = referenceAt(10, files)
  const artifacts = { 'test-speed-frontend': { files }, 'test-speed-frontend-component': {} }

  const given = reportOn(t, artifacts, { budgets: SCALED_BUDGETS, reference })
  assert.deepEqual(given.violations, [])
  assert.match(given.text, /\| frontend \| 3\.00 \| frontend component 3\.00 \|/)
  const unscaled = { ...SCALED_BUDGETS, runSpeed: {} }
  assert.equal(reportOn(t, artifacts, { budgets: unscaled }).violations.length, 25)
})

test('a new reference keeps the budgets as strict, and takes in new files', () => {
  const files = timedFiles('frontend', 25, 1)
  const reference = referenceAt(1, files)
  const at = (speed) => ({
    files: [
      ...files.map((file) => ({ ...file, seconds: speed })),
      { ...files[0], file: 'frontend/src/new.test.tsx', seconds: 4 * speed },
      { ...files[0], file: 'frontend/src/quick.test.tsx', seconds: 0.05 * speed },
      { ...files[0], kind: 'policy', file: 'frontend/src/a.policy.test.ts' },
      { ...files[0], package: 'intake-server', file: 'intake-server/src/a.test.ts' },
    ],
  })
  const { runSpeed } = SCALED_BUDGETS
  const other = { 'intake-server unit': { 'intake-server/src/b.test.ts': 1 } }

  assert.deepEqual(
    nextReference('frontend', [at(0.5), at(0.8), at(3)], runSpeed, { ...reference, ...other }),
    {
      ...other,
      'frontend component': { ...reference['frontend component'], 'frontend/src/new.test.tsx': 4 },
    },
  )
  assert.throws(
    () => nextReference('frontend', [{ files: files.slice(6) }], runSpeed, reference),
    /too few of frontend component's reference times/,
  )
  assert.throws(() => nextReference('backend', [], runSpeed, reference), /no speed groups/)

  // A file the runs lack is dropped once it is gone, but not while it only ran in another job.
  const wider = referenceAt(1, [...files, { file: 'frontend/src/other.test.ts' }])
  const refresh = (exists) => nextReference('frontend', [{ files }], runSpeed, wider, exists)
  assert.deepEqual(
    refresh(() => false),
    reference,
  )
  assert.throws(
    () => refresh(() => true),
    /no run has 1 reference files of frontend component, such as .*other\.test\.ts/,
  )
})

test('a job whose test kit run ended early is not judged by that run’s time', (t) => {
  const { files } = packagesRun(1)
  // Its Vitest run failed, so its node:test run never started.
  const elapsed = { 'test-kit test:unit': 0.8, [CONTRACTS_GATE]: 64 }
  const over = (failedRuns) =>
    reportOn(
      t,
      { 'test-speed-intake-packages': { files, elapsed, failedRuns } },
      { suites: ['intake'], ...CHECKED_IN },
    ).violations
  assert.deepEqual(over(['test-kit test:unit']), [])
  assert.equal(over([]).length, 1)
})

test('a file that failed tells no speed, whichever runner reports it', () => {
  // As Vitest writes a file whose import throws, one whose hook throws, and one with a failed case.
  const names = Object.keys(CHECKED_IN.reference['frontend feature'])
  const row = (name, status, seconds, assertionResults) => ({
    name: `${ROOT}/${name}`,
    status,
    startTime: 1000,
    endTime: 1000 + seconds * 1000,
    assertionResults,
  })
  const report = {
    testResults: names.map((name, index) =>
      index % 2 === 1
        ? row(name, 'failed', 0.001, [{ fullName: 'x', status: 'failed', duration: 1 }])
        : row(name, 'failed', 0, index % 4 ? [{ fullName: 'x', status: 'skipped' }] : []),
    ),
  }
  const projects = names.map((file) => ({ file: `${ROOT}/${file}`, projectName: 'feature' }))
  const features = readVitest(report, 'frontend', projects)
  assert.ok(features.every((file) => file.failed))
  const others = ['frontend unit', 'frontend unit-dom'].flatMap((group) => filesOf(group, 1.5))
  const result = judge([...others, ...features], { 'frontend unit': 9.4 })
  assert.deepEqual(Object.keys(result.speedGroups.frontend), ['frontend unit', 'frontend unit-dom'])
  assert.deepEqual(result.violations, [])

  // As Node 24 writes a failed case.
  const junit = `<testsuites>
<testcase name="ok" time="0.1" classname="test" file="${ROOT}/test-kit/src/a.test.ts"/>
<testcase name="bad" time="0.1" classname="test" file="${ROOT}/test-kit/src/b.test.ts" failure="a &quot;q&quot; &lt;x>">
<failure type="testCodeFailure" message="a &quot;q&quot; &lt;x>"></failure></testcase>
</testsuites>`
  assert.deepEqual(
    readJunit(junit, 'test-kit').map((file) => file.failed),
    [undefined, true],
  )
})

test('a file that skipped every case tells no speed, and keeps its reference time', () => {
  const files = timedFiles('a', 5, 1).map((file) => ({ ...file, kind: 'unit' }))
  const [skipped, ...rest] = files
  const given = [{ ...skipped, seconds: 0 }, ...rest]
  const reference = referenceAt(1, files, 'a unit')
  const speedOf = (own) => evaluate(own, {}, GROUPED_BUDGETS, [], reference).runSpeed.a
  // Without it, the group is one file short of being measured.
  assert.equal(speedOf(files), 1)
  assert.equal(speedOf(given), undefined)

  const runSpeed = { minimumFiles: 4, groups: { a: ['a unit'] } }
  const refresh = (...runs) => nextReference('a', runs, runSpeed, reference, () => true)
  assert.deepEqual(refresh({ files }, { files: given }), reference)
  // It was reported, so the runs lack nothing, and it keeps the time it had.
  assert.deepEqual(refresh({ files: given }), reference)
  assert.throws(() => refresh({ files: rest }), /no run has 1 reference files of a unit/)
  // One that moved to another group leaves this one.
  assert.deepEqual(
    refresh({ files: [{ ...skipped, kind: 'policy' }, ...rest] }),
    referenceAt(1, rest, 'a unit'),
  )
})

test('a new reference takes in one group that changed, slower or quicker, and keeps the others', () => {
  const group = (pkg, seconds) =>
    timedFiles(pkg, 5, seconds).map((file) => ({ ...file, kind: 'unit' }))
  const reference = {
    ...referenceAt(1, group('a', 1), 'a unit'),
    ...referenceAt(1, group('b', 1), 'b unit'),
    'c test:unit': 2,
  }
  const { runSpeed } = GROUPED_BUDGETS
  for (const change of [0.5, 2]) {
    // The same change on a runner of normal speed and one half as fast again.
    const runs = [1, 1.5].map((speed) => ({
      files: [...group('a', change * speed), ...group('b', speed)],
      elapsed: { 'c test:unit': 2 * speed },
    }))
    assert.deepEqual(nextReference('a', runs, runSpeed, reference), {
      ...reference,
      ...referenceAt(change, group('a', 1), 'a unit'),
    })
  }
  assert.throws(
    () => nextReference('a', [{ files: group('a', 1) }], runSpeed, reference),
    /no run has c test:unit's elapsed time/,
  )

  // The whole run alone, quicker or slower.
  for (const change of [0.5, 2]) {
    const runs = [1, 1.5].map((speed) => ({
      files: [...group('a', speed), ...group('b', speed)],
      elapsed: { 'c test:unit': 2 * change * speed },
    }))
    const expected = { ...reference, 'c test:unit': 2 * change }
    assert.deepEqual(nextReference('a', runs, runSpeed, reference), expected)
  }

  // Without a group the job ran, one that changed would pass for the runner's speed.
  const whole = { files: [...group('a', 1), ...group('b', 1)], elapsed: { 'c test:unit': 2 } }
  for (const absent of [{ failedRuns: ['c test:unit'] }, { missing: ['reports/b.json'] }]) {
    assert.throws(
      () => nextReference('a', [whole, { ...whole, ...absent }], runSpeed, reference),
      /a run did not finish (c test:unit|reports\/b\.json); use runs that passed/,
    )
  }
  const skippedOne = whole.files.map((file) =>
    file.file === group('b', 1)[0].file ? { ...file, seconds: 0 } : file,
  )
  assert.throws(
    () => nextReference('a', [whole, { ...whole, files: skippedOne }], runSpeed, reference),
    /too few of b unit's reference times/,
  )
})

test('a group that became quick keeps its files in a new reference', () => {
  const group = (pkg, seconds) =>
    timedFiles(pkg, 5, seconds).map((file) => ({ ...file, kind: 'unit' }))
  const reference = {
    ...referenceAt(0.3, group('a', 1), 'a unit'),
    ...referenceAt(1, group('b', 1), 'b unit'),
    'c test:unit': 2,
  }
  const quickNew = { ...group('a', 0.05)[0], file: 'a/src/new.test.ts' }
  const run = (seconds) => ({
    files: [...group('a', seconds), quickNew, ...group('b', 1)],
    elapsed: { 'c test:unit': 2 },
  })
  // The last is under the reference's own precision.
  for (const [seconds, kept] of [
    [0.05, 0.05],
    [0.0004, 0.001],
  ]) {
    const next = nextReference('a', [run(seconds)], GROUPED_BUDGETS.runSpeed, reference)
    assert.deepEqual(next['a unit'], referenceAt(kept, group('a', 1), 'a unit')['a unit'])
  }
})

test('each frontend project is timed, and named when its command failed or left no report', (t) => {
  const paths = writeInputs(t, {
    'unit.json': vitestReport([['frontend/src/a.test.ts', 1]]),
    'scripts.json': vitestReport([['frontend/scripts/b.test.ts', 1]]),
    'projects.json': [
      { file: join(ROOT, 'frontend/src/a.test.ts'), projectName: 'unit' },
      { file: join(ROOT, 'frontend/scripts/b.test.ts'), projectName: 'scripts' },
    ],
  })
  const outcomes = {
    unit: { status: 0, reportFile: paths['unit.json'] },
    // A worker that crashed may still leave a report, without the files it never reached.
    scripts: { status: 1, reportFile: paths['scripts.json'] },
    policy: { status: 0, reportFile: '/nonexistent/report.json' },
  }
  const directory = dirname(paths['unit.json'])
  const planned = Object.keys(outcomes).map((project) => [project])
  const failed = ['frontend scripts', 'frontend policy']
  assert.deepEqual(
    timeProjects(directory, planned, ([project]) => outcomes[project]),
    failed,
  )

  const speed = join(directory, 'speed.json')
  const { status, stderr } = spawnSync(
    process.execPath,
    [
      join(ROOT, 'tooling/test-budgets/timings.cjs'),
      speed,
      ...['--artifact', 'test-speed-frontend'],
      ...['--vitest', `frontend=${join(directory, 'vitest.json')}`],
      ...['--vitest-projects', `frontend=${paths['projects.json']}`],
      ...['--elapsed-file', join(directory, 'elapsed.json')],
    ],
    { encoding: 'utf8' },
  )
  assert.equal(status, 0, stderr)
  const written = JSON.parse(readFileSync(speed, 'utf8'))
  assert.deepEqual(Object.keys(written.elapsed), ['frontend unit', ...failed])
  assert.deepEqual(written.failedRuns, failed)
  assert.equal(written.files.length, 2)
})

test('renaming moved files in the reference lets it be refreshed', () => {
  const files = timedFiles('a', 5, 1).map((file) => ({ ...file, kind: 'unit' }))
  const moved = files.map((file) => ({ ...file, file: file.file.replace('/src/', '/src/moved/') }))
  const runSpeed = { minimumFiles: 5, groups: { a: ['a unit'] } }
  const refresh = (reference) => nextReference('a', [{ files: moved }], runSpeed, reference)
  assert.throws(() => refresh(referenceAt(1, files, 'a unit')), /too few of a unit's reference/)
  const renamed = referenceAt(1, moved, 'a unit')
  assert.deepEqual(refresh(renamed), renamed)
})

test('every speed group has a checked-in reference with files to spare', () => {
  const { minimumFiles, groups } = CHECKED_IN.budgets.runSpeed
  const names = Object.values(groups).flat()
  assert.deepEqual(Object.keys(CHECKED_IN.reference).sort(), [...names].sort())
  for (const name of names) {
    const times = CHECKED_IN.reference[name]
    if (typeof times === 'number') {
      assert.ok(times > 0, name)
      continue
    }
    const present = Object.keys(times).filter((file) => existsSync(join(ROOT, file)))
    // A group under `minimumFiles` measures nothing.
    assert.ok(
      present.length >= minimumFiles + 2,
      `${name}: ${present.length} files left; rename moved files in reference.json, then refresh it`,
    )
  }
})

test('an elapsed gate that is a plain number is not scaled by the run speed', () => {
  const files = timedFiles('frontend', 25, 2)
  const result = evaluate(
    files,
    { 'frontend component': 150 },
    SCALED_BUDGETS,
    [],
    referenceAt(1, files),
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

/** A checked-in group's files, each `speed` times slower than its reference time. */
function filesOf(group, speed) {
  const [packageName, project] = group.split(' ')
  const kind = project === 'unit-dom' ? 'unit' : project
  return Object.entries(CHECKED_IN.reference[group]).map(([file, seconds]) => ({
    file,
    package: packageName,
    ...(packageName === 'frontend' && { project }),
    kind,
    seconds: seconds * speed,
    tests: [],
  }))
}

function judge(files, elapsed) {
  return evaluate(files, elapsed, CHECKED_IN.budgets, CHECKED_IN.allow, CHECKED_IN.reference)
}

/** The scripts run's time on a runner of this speed. */
function scriptsAt(speed) {
  return { 'frontend scripts': CHECKED_IN.reference['frontend scripts'] * speed }
}

function failedGates(files, elapsed) {
  return judge(files, elapsed).violations.filter((line) => line.includes(' s elapsed '))
}

function slowed(elapsed, times) {
  return Object.fromEntries(Object.entries(elapsed).map(([gate, s]) => [gate, s * times]))
}

const FRONTEND_OTHER = ['frontend unit', 'frontend unit-dom', 'frontend feature']

function frontendOtherFiles(speed, changed = {}) {
  return FRONTEND_OTHER.flatMap((group) => filesOf(group, speed * (changed[group] ?? 1)))
}

// What the elapsed gates took in CI runs of December 2026, by the runs' speed factor.
const FRONTEND_RUNS = [
  [
    1.5,
    {
      'frontend unit': 9.36,
      'frontend unit-dom': 36.7,
      'frontend policy': 4.67,
      'frontend feature': 68.7,
    },
  ],
  [
    2.69,
    {
      'frontend unit': 15.7,
      'frontend unit-dom': 65.2,
      'frontend policy': 8.73,
      'frontend feature': 129.8,
    },
  ],
]

test('no enforced frontend gate fails for the runner’s speed alone', () => {
  for (const [speed, elapsed] of FRONTEND_RUNS) {
    assert.deepEqual(
      failedGates(frontendOtherFiles(speed), { ...elapsed, ...scriptsAt(speed) }),
      [],
    )
  }
  for (const [speed, seconds] of [
    [0.98, 436],
    [1.82, 803],
  ]) {
    const files = filesOf('frontend component', speed)
    assert.deepEqual(failedGates(files, { 'frontend component': seconds }), [])
  }
})

test('a frontend project that is really slower fails its own gate, on a fast runner and a slow one', () => {
  for (const [speed, elapsed] of FRONTEND_RUNS) {
    for (const gate of [...FRONTEND_OTHER, 'frontend policy']) {
      const slowGate = { ...elapsed, ...scriptsAt(speed), [gate]: elapsed[gate] * 2.3 }
      // Its cases, or only its import and setup, which no file's time includes.
      for (const files of [frontendOtherFiles(speed, { [gate]: 2.3 }), frontendOtherFiles(speed)]) {
        const failed = failedGates(files, slowGate)
        assert.equal(failed.length, 1, `${gate} at ${speed}`)
        assert.ok(failed[0].startsWith(`${gate}: `))
      }
    }
  }
})

test('every frontend file slower at once fails, because the scripts run is mostly start-up', () => {
  const [speed, elapsed] = FRONTEND_RUNS[0]
  const slow = { ...slowed(elapsed, 1.6), ...scriptsAt(speed) }
  assert.deepEqual(
    failedGates(frontendOtherFiles(speed * 1.6), slow).map((line) => line.split(':')[0]),
    ['frontend unit-dom', 'frontend feature'],
  )
})

test('one frontend file that is really slower fails, and slow feature files do not excuse it', () => {
  const [speed, elapsed] = FRONTEND_RUNS[0]
  for (const changed of [{}, { 'frontend feature': 3 }]) {
    const files = frontendOtherFiles(speed, changed)
    const slow = files.find((file) => file.project === 'unit')
    const given = files.map((file) => (file === slow ? { ...file, seconds: 6 } : file))
    assert.deepEqual(judge(given, { ...elapsed, ...scriptsAt(speed) }).violations, [
      `${slow.file}: 6.00 s over the unit budget of 2.6 s × 1.50 for this run's speed`,
    ])
  }
})

test('a job with one group reads a slowdown of all of it as a slow runner, until its gate’s ceiling', () => {
  const at = (times) =>
    failedGates(filesOf('frontend component', times), { 'frontend component': 450 * times })
  assert.deepEqual(at(2), [])
  // Below the ceiling, 700 s is too long on a runner of normal speed and not on a slow one.
  const seconds = { 'frontend component': 700 }
  assert.deepEqual(failedGates(filesOf('frontend component', 1), seconds), [
    "frontend component: 700.00 s elapsed over its gate of 580 s × 1.00 for this run's speed",
  ])
  assert.deepEqual(failedGates(filesOf('frontend component', 1.5), seconds), [])
  assert.deepEqual(at(2.3), ['frontend component: 1035.00 s elapsed over its ceiling of 1000 s'])
})

test('a scaled gate falls back to its ceiling, and says so, when the run’s speed is unknown', () => {
  const few = filesOf('frontend unit-dom', 1).slice(0, 4)
  const at = (seconds) => judge(few, { 'frontend unit-dom': seconds })
  assert.deepEqual(at(61).violations, [])
  assert.ok(
    at(61).notices.includes(
      "frontend unit-dom: this run's speed is unknown, so only its ceiling of 102 s applies",
    ),
  )
  assert.deepEqual(at(103).violations, [
    'frontend unit-dom: 103.00 s elapsed over its ceiling of 102 s',
  ])
})

test('the feature gate ends at its ceiling, however slow the run', () => {
  const at = (seconds) => failedGates(frontendOtherFiles(5), { 'frontend feature': seconds })
  assert.deepEqual(at(189), [])
  assert.deepEqual(at(191), ['frontend feature: 191.00 s elapsed over its ceiling of 190 s'])
})

const INTAKE_GATE = 'intake-server test:unit'

test('the intake unit run’s gate scales with its own files’ speed, whatever quick files are added', () => {
  const quick = timedFiles('intake-server', 400, 0.1).map((file) => ({ ...file, kind: 'unit' }))
  const at = (speed, seconds) =>
    failedGates([...filesOf('intake-server unit', speed), ...quick], { [INTAKE_GATE]: seconds })
  // The slowest CI run measured, and the same time on a runner of normal speed.
  assert.deepEqual(at(1.76, 662), [])
  assert.deepEqual(at(1, 662), [
    `${INTAKE_GATE}: 662.00 s elapsed over its gate of 500 s × 1.00 for this run's speed`,
  ])
  assert.deepEqual(at(3, 801), [`${INTAKE_GATE}: 801.00 s elapsed over its ceiling of 800 s`])
})

const CONTRACTS_GATE = 'contracts test:unit'

/** The Packages and tooling job at a runner's speed, with contracts' own files slowed further. */
function packagesRun(speed, { contracts = 1 } = {}) {
  return {
    files: [
      ...filesOf('contracts contract', speed * contracts),
      ...filesOf('media-decoder unit', speed),
    ],
    elapsed: { 'test-kit test:unit': CHECKED_IN.reference['test-kit test:unit'] * speed },
  }
}

test('the contracts gate allows for a slow runner, and not for slower contracts', () => {
  const at = (speed, seconds, changed) => {
    const { files, elapsed } = packagesRun(speed, changed)
    return failedGates(files, { ...elapsed, [CONTRACTS_GATE]: seconds })
  }
  // The fastest and slowest CI runs measured; the second failed the old fixed gate of 90 s.
  assert.deepEqual(at(0.7, 46.8), [])
  assert.deepEqual(at(1.35, 94.5), [])
  // As when the validators its files share take half as long again.
  assert.equal(at(0.7, 46.8 * 1.5, { contracts: 1.5 }).length, 1)
  assert.equal(at(1, 64 * 1.5, { contracts: 1.5 }).length, 1)
  assert.deepEqual(at(1.35, 94.5 * 1.5, { contracts: 1.5 }), [
    `${CONTRACTS_GATE}: 141.75 s elapsed over its gate of 85 s × 1.35 for this run's speed`,
  ])
  assert.deepEqual(at(2, 121), [`${CONTRACTS_GATE}: 121.00 s elapsed over its ceiling of 120 s`])
})

test('a contracts file’s budget scales with the runner, and not with slower contracts', () => {
  const file = {
    file: 'contracts/src/slow.test.ts',
    package: 'contracts',
    kind: 'unit',
    seconds: 3.3,
    tests: [],
  }
  const at = (speed, changed) => {
    const { files, elapsed } = packagesRun(speed, changed)
    return judge([...files, file], elapsed).violations
  }
  assert.deepEqual(at(1.35), [])
  assert.deepEqual(at(1, { contracts: 1.5 }), [
    'contracts/src/slow.test.ts: 3.30 s over the unit budget of 2.6 s',
  ])
})

test('the report shows the gate a run was held to', (t) => {
  const { text } = reportOn(
    t,
    {
      'test-speed-frontend': {
        files: frontendOtherFiles(2),
        elapsed: { 'frontend unit-dom': 50, 'frontend feature': 90 },
      },
    },
    CHECKED_IN,
  )
  assert.match(text, /\| frontend unit-dom \| 50\.00 \| 68\.00 \|/)
  assert.match(text, /\| frontend feature \| 90\.00 \| 116\.00 \|/)
})

test('the intake server’s slow tiers do not tell its unit files’ speed', () => {
  const slowIntegration = timedFiles('intake-server', 40, 5).map((file) => ({
    ...file,
    kind: 'integration',
  }))
  const unit = {
    file: 'intake-server/src/slow.test.ts',
    package: 'intake-server',
    kind: 'unit',
    seconds: 3.1,
    tests: [],
  }
  const alone = judge(slowIntegration, {})
  assert.deepEqual([alone.runSpeed, alone.notices], [{}, []])
  assert.deepEqual(judge([...slowIntegration, unit], {}).violations, [
    'intake-server/src/slow.test.ts: 3.10 s over the unit budget of 2.6 s',
  ])
  const slowRun = judge([...slowIntegration, ...filesOf('intake-server unit', 1.5), unit], {})
  assert.equal(slowRun.runSpeed['intake-server'].toFixed(2), '1.50')
  assert.ok(!slowRun.violations.some((line) => line.startsWith(unit.file)))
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
  const paths = {}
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
  })
  const { files } = timingsOf([
    ...['--vitest', `test-kit=${paths['test-kit.json']}`],
    ...['--vitest', `media-decoder=${paths['media-decoder.json']}`],
  ])
  assert.deepEqual(
    files.map((file) => [file.package, file.runner]),
    [
      ['test-kit', 'vitest'],
      ['media-decoder', 'vitest'],
    ],
  )
  const budgets = {
    ...NO_BUDGETS,
    perFileSeconds: { unit: 1 },
    enforced: ['file:test-kit:unit'],
  }
  const result = evaluate(files, {}, budgets, [])
  assert.deepEqual(result.violations, [
    'test-kit/src/slow.test.ts: 3.00 s over the unit budget of 1 s',
  ])
  assert.deepEqual(result.notices, [
    'media-decoder/src/slow.test.ts: 3.00 s over the unit budget of 1 s (report only)',
  ])
})

function reconcile(t, inputs, reports) {
  const paths = writeInputs(t, { 'collection.json': COLLECTION, ...inputs })
  return timingsOf([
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
  assert.deepEqual(result.unreported, [])
})

test('a covered package with no report is named, given or not written', (t) => {
  const notGiven = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--junit', 'test-kit', 'test-kit.xml'],
  ])
  assert.deepEqual(notGiven.unreported, ['media-decoder: no Vitest report, for 1 collected file'])

  const notWritten = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--junit', 'test-kit', 'test-kit.xml'],
    ['--vitest', 'media-decoder', 'never-written.json'],
  ])
  assert.deepEqual(notWritten.unreported, ['media-decoder: no Vitest report, for 1 collected file'])
  assert.equal(notWritten.missing.length, 1)
})

test('a project another job runs is not expected here, and no other file is excused', (t) => {
  const paths = writeInputs(t, {
    'collection.json': [
      ...COLLECTION,
      { package: 'test-kit', file: 'src/a.deep.test.ts', runner: 'vitest', project: 'deep' },
    ],
    ...ALL_REPORTS,
  })
  const reports = [
    ...['--vitest', `test-kit=${paths['test-kit.json']}`],
    ...['--collection', paths['collection.json'], '--package', 'test-kit'],
  ]
  const noJunit = 'test-kit: no node:test JUnit report, for 1 collected file'
  assert.deepEqual(timingsOf(reports).unreported, [
    'test-kit/src/a.deep.test.ts: no row in test-kit’s Vitest report',
    noJunit,
  ])
  assert.deepEqual(timingsOf([...reports, '--elsewhere', 'test-kit=deep']).unreported, [noJunit])
  assert.throws(() => timingsOf([...reports, '--elsewhere', 'test-kit']), /--elsewhere needs/)
})

test('a kept node:test file with no row fails by name, though the package’s Vitest report is there', (t) => {
  const noJunit = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--vitest', 'media-decoder', 'media-decoder.json'],
  ])
  assert.deepEqual(noJunit.unreported, [
    'test-kit: no node:test JUnit report, for 1 collected file',
  ])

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
  assert.deepEqual(otherRowsOnly.unreported, [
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
  assert.deepEqual(wrongRunner.unreported, [
    'test-kit/src/profile.test.ts: no row in test-kit’s Vitest report',
    'test-kit/src/owned.test.ts: no row in test-kit’s node:test JUnit report',
  ])

  const wrongLabel = reconcile(t, ALL_REPORTS, [
    ['--vitest', 'test-kit', 'test-kit.json'],
    ['--junit', 'test-kit', 'test-kit.xml'],
    ['--vitest', 'test-kit', 'media-decoder.json'],
  ])
  assert.deepEqual(wrongLabel.unreported, ['media-decoder: no Vitest report, for 1 collected file'])
})

test('reconciliation needs the collection list and the packages it covers, and a covered package needs files', (t) => {
  assert.throws(() => timingsOf(['--package', 'test-kit']), /--package needs --collection/)
  const paths = writeInputs(t, { 'collection.json': COLLECTION })
  assert.throws(
    () => timingsOf(['--collection', paths['collection.json']]),
    /--collection needs --package/,
  )
  const unknown = timingsOf(['--collection', paths['collection.json'], '--package', 'contracts'])
  assert.deepEqual(unknown.unreported, ['contracts: no file in the collection list'])
})

test('the frontend still takes its kinds from its projects and scales, and a Node package under Vitest does not scale', (t) => {
  const paths = writeInputs(t, { 'vitest.json': VITEST, 'projects.json': VITEST_PROJECTS })
  const { files: frontend } = timingsOf([
    ...['--vitest', `frontend=${paths['vitest.json']}`],
    ...['--vitest-projects', `frontend=${paths['projects.json']}`],
  ])
  assert.deepEqual(
    frontend.map((file) => [file.file, file.package, file.project, file.kind]),
    [
      ['frontend/src/lifecycle/write-gate.dom.test.ts', 'frontend', 'unit-dom', 'unit'],
      ['frontend/src/App.feature.test.tsx', 'frontend', 'feature', 'feature'],
    ],
  )
  const budgets = JSON.parse(readFileSync(join(ROOT, 'tooling/test-budgets/budgets.json'), 'utf8'))
  assert.deepEqual(evaluate(frontend, {}, budgets, []).violations, [
    'frontend/src/App.feature.test.tsx > renders the app: 16.00 s over the feature per-test budget of 15 s',
  ])

  const slowRun = Array.from({ length: 25 }, (_, index) => [`test-kit/src/f${index}.test.ts`, 2])
  const files = readVitest(vitestReport([...slowRun, ['test-kit/src/slow.test.ts', 3]]), 'test-kit')
  const evaluated = evaluate(files, {}, budgets, [])
  assert.deepEqual(evaluated.runSpeed, {})
  assert.deepEqual(evaluated.violations, [
    'test-kit/src/slow.test.ts: 3.00 s over the unit budget of 2.6 s',
  ])
})
