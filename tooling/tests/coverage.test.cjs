'use strict'

const assert = require('node:assert/strict')
const {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const {
  SUITES,
  exitCode,
  flagOf,
  lcovTotals,
  measuredRuns,
  mergedTotals,
  parseArguments,
  readTotals,
  renderSummary,
} = require('../test-coverage/run.cjs')
const { LEVELS } = require('../test-obligations/levels.cjs')

const ROOT = join(__dirname, '../..')

// Two files. Counted by hand: lines 3 of 5, functions 1 of 3, branches 2 of 6.
const TWO_FILES = [
  'TN:',
  'SF:src/a.ts',
  'FNF:2',
  'FNH:1',
  'BRF:4',
  'BRH:2',
  'LH:2',
  'LF:3',
  'end_of_record',
  'TN:',
  'SF:src/b.ts',
  'FNF:1',
  'FNH:0',
  'LF:2',
  'LH:1',
  'BRF:2',
  'BRH:0',
  'end_of_record',
  '',
].join('\n')

test('lcov totals sum each file’s found and hit counts, in either order', () => {
  assert.deepEqual(lcovTotals(TWO_FILES), {
    files: 2,
    lines: { found: 5, hit: 3 },
    functions: { found: 3, hit: 1 },
    branches: { found: 6, hit: 2 },
  })
})

test('a record cut off after a complete one adds nothing to the totals', () => {
  const truncated = `${TWO_FILES}SF:src/c.ts\nLF:10\nLH:10\nFNF:4\nBRF:2\n`

  assert.deepEqual(lcovTotals(truncated), lcovTotals(TWO_FILES))
})

test('an empty report has no files and zero counts', () => {
  assert.deepEqual(lcovTotals(''), {
    files: 0,
    lines: { found: 0, hit: 0 },
    functions: { found: 0, hit: 0 },
    branches: { found: 0, hit: 0 },
  })
})

test('a level’s totals are read from its report; a missing or empty report is null', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coverage-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(join(directory, 'contracts/unit'), { recursive: true })
  writeFileSync(join(directory, 'contracts/unit/lcov.info'), TWO_FILES)

  assert.equal(readTotals(directory, 'contracts', 'unit').lines.hit, 3)
  assert.equal(readTotals(directory, 'contracts', 'other'), null)
  assert.equal(readTotals(directory, 'frontend', 'unit'), null)

  // What a run that collected nothing can leave.
  mkdirSync(join(directory, 'test-kit/unit'), { recursive: true })
  writeFileSync(join(directory, 'test-kit/unit/lcov.info'), 'TN:\n')
  assert.equal(readTotals(directory, 'test-kit', 'unit'), null)
  assert.equal(existsSync(join(directory, 'test-kit/unit/lcov.info')), false)

  // A record cut off before its end is not a counted file.
  mkdirSync(join(directory, 'media-decoder/other'), { recursive: true })
  writeFileSync(join(directory, 'media-decoder/other/lcov.info'), 'TN:\nSF:src/a.ts\nLF:3\n')
  assert.equal(readTotals(directory, 'media-decoder', 'other'), null)
})

// One file as two levels ran it. Line 1 is hit by both, 2 by the unit level, 3 by the other and
// 4 by neither; `f` is called only at the other level, and one of two branches only at the unit.
const UNIT_LEVEL = [
  'SF:src/a.ts',
  'FN:1,f',
  'FN:3,g',
  'FNDA:0,f',
  'FNDA:0,g',
  'DA:1,2',
  'DA:2,1',
  'DA:3,0',
  'DA:4,0',
  'BRDA:1,0,0,1',
  'BRDA:1,0,1,-',
  'end_of_record',
  '',
].join('\n')
const OTHER_LEVEL = [
  'SF:src/a.ts',
  'FN:1,f',
  'FN:3,g',
  'FNDA:4,f',
  'FNDA:0,g',
  'DA:1,1',
  'DA:2,0',
  'DA:3,5',
  'DA:4,0',
  'BRDA:1,0,0,0',
  'BRDA:1,0,1,0',
  'end_of_record',
  'SF:src/b.ts',
  'DA:1,1',
  'end_of_record',
  '',
].join('\n')

test('a suite’s totals over its levels count each line once, hit when any level hit it', () => {
  assert.deepEqual(mergedTotals([UNIT_LEVEL, OTHER_LEVEL]), {
    files: 2,
    lines: { found: 5, hit: 4 },
    functions: { found: 2, hit: 1 },
    branches: { found: 2, hit: 1 },
  })
  assert.deepEqual(mergedTotals([UNIT_LEVEL]).lines, { found: 4, hit: 2 })
  // A record cut off before its end adds nothing.
  assert.deepEqual(mergedTotals([UNIT_LEVEL, 'SF:src/c.ts\nDA:1,1\n']).files, 1)
})

test('every project of a suite is measured at one level, or named as not measured', () => {
  const { PROJECTS } = require('../test-placement/node-projects.cjs')
  const NOT_MEASURED = {
    contracts: ['deep'],
    'intake-server': ['integration', 'functional', 'functional-serial'],
  }
  for (const [suite, levels] of Object.entries(LEVELS)) {
    const measured = [...levels.unit, ...levels.other]
    assert.equal(new Set(measured).size, measured.length, `${suite}: a project in two levels`)
    if (suite !== 'frontend') {
      const projects = PROJECTS[suite].map((project) => project.name)
      assert.deepEqual(
        [...measured, ...(NOT_MEASURED[suite] ?? [])].sort(),
        [...projects].sort(),
        suite,
      )
    }
  }
  assert.deepEqual(Object.keys(LEVELS), Object.keys(SUITES))
})

test('no suite names selects every suite, and named suites keep the table’s order', () => {
  assert.deepEqual(parseArguments([]), {
    suites: Object.keys(SUITES),
    tolerateTestFailures: false,
    summaryFile: null,
  })
  assert.deepEqual(parseArguments(['intake-server', 'contracts']).suites, [
    'contracts',
    'intake-server',
  ])
  assert.deepEqual(parseArguments(['frontend', 'frontend']).suites, ['frontend'])
})

test('the flags are read, and a bad argument is refused', () => {
  const parsed = parseArguments([
    '--tolerate-test-failures',
    '--summary-file',
    'out.md',
    'frontend',
  ])
  assert.equal(parsed.tolerateTestFailures, true)
  assert.equal(parsed.summaryFile, 'out.md')
  assert.deepEqual(parsed.suites, ['frontend'])

  assert.throws(() => parseArguments(['backend']), /unknown suite backend/)
  assert.throws(() => parseArguments(['--summary-file']), /--summary-file needs a path/)
  assert.throws(
    () => parseArguments(['--summary-file', '--tolerate-test-failures']),
    /--summary-file needs a path/,
  )
  assert.throws(() => parseArguments(['--nope']), /unknown option --nope/)
})

const TOTALS = lcovTotals(TWO_FILES)

test('the summary has a row per level, a row per suite and a total over the suites', () => {
  const summary = renderSummary(
    [
      { suite: 'contracts', level: 'unit', passed: true, totals: TOTALS },
      { suite: 'contracts', level: 'other', passed: true, totals: TOTALS },
      { suite: 'test-kit', level: 'unit', passed: true, totals: TOTALS },
    ],
    { contracts: TOTALS, 'test-kit': TOTALS },
  )
  const lines = summary.split('\n')

  assert.ok(
    lines.includes('| contracts | unit | passed | 2 | 60.0% (3/5) | 33.3% (1/3) | 33.3% (2/6) |'),
  )
  assert.ok(
    lines.includes('| contracts | other | passed | 2 | 60.0% (3/5) | 33.3% (1/3) | 33.3% (2/6) |'),
  )
  assert.ok(
    lines.includes('| contracts | **all** |  | 2 | 60.0% (3/5) | 33.3% (1/3) | 33.3% (2/6) |'),
  )
  // The total adds each suite once, not each of its levels.
  assert.ok(lines.includes('| **Total** |  |  | 4 | 60.0% (6/10) | 33.3% (2/6) | 33.3% (4/12) |'))
  assert.doesNotMatch(summary, /figures are incomplete/)
})

test('a failed level and a level without a report are named below the table', () => {
  const summary = renderSummary(
    [
      { suite: 'frontend', level: 'unit', passed: false, totals: TOTALS },
      { suite: 'contracts', level: 'other', passed: false, totals: null },
    ],
    { frontend: TOTALS },
  )

  assert.match(summary, /\| frontend \| unit \| failed \| 2 \|/)
  assert.match(summary, /\| contracts \| other \| failed \| no report \| – \| – \| – \|/)
  assert.match(summary, /Tests failed under coverage in frontend \(unit\), contracts \(other\)/)
  assert.match(summary, /No report from contracts \(other\)/)
  // The total counts only the suite that reported.
  assert.match(summary, /\| \*\*Total\*\* \|  \|  \| 2 \| 60\.0% \(3\/5\)/)
})

test('a count of zero found shows a dash, not a division by zero', () => {
  const empty = lcovTotals('')
  const summary = renderSummary([
    { suite: 'contracts', level: 'unit', passed: true, totals: empty },
  ])

  assert.match(summary, /\| contracts \| unit \| passed \| 0 \| – \| – \| – \|/)
})

test('failed tests fail the run unless tolerated; a missing report always fails it', () => {
  const passed = { suite: 'contracts', level: 'unit', passed: true, totals: TOTALS }
  const failed = { suite: 'frontend', level: 'other', passed: false, totals: TOTALS }
  const missing = { suite: 'test-kit', level: 'unit', passed: true, totals: null }

  assert.equal(exitCode([passed], { tolerateTestFailures: false }), 0)
  assert.equal(exitCode([passed, failed], { tolerateTestFailures: false }), 1)
  assert.equal(exitCode([passed, failed], { tolerateTestFailures: true }), 0)
  assert.equal(exitCode([passed, missing], { tolerateTestFailures: true }), 1)
})

/** The `key: value` settings of every Coveralls step in the workflow, one object per step. */
function coverallsSteps(workflow) {
  return workflow
    .split(/\n\s*- name: /)
    .filter((step) => step.includes('uses: coverallsapp/github-action@'))
    .map((step) =>
      Object.fromEntries([...step.matchAll(/^\s+([a-z-]+): (.+)$/gm)].map((m) => [m[1], m[2]])),
    )
}

test('every suite’s level uploads under its own flag, and the closing step carries each forward', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/coverage.yml'), 'utf8')
  const steps = coverallsSteps(workflow)
  const uploads = steps.filter((step) => step.parallel === 'true')
  const closing = steps.filter((step) => step['parallel-finished'] === 'true')

  const runs = measuredRuns()
  const flags = runs.map(({ suite, level }) => flagOf(suite, level))
  assert.equal(runs.length, 10)
  assert.deepEqual(uploads.map((step) => step['flag-name']).sort(), [...flags].sort())
  assert.equal(new Set(flags).size, flags.length)

  for (const { suite, level } of runs) {
    const upload = uploads.find((step) => step['flag-name'] === flagOf(suite, level))
    assert.equal(upload.file, `coverage/${suite}/${level}/lcov.info`)
    assert.equal(upload['base-path'], SUITES[suite].directory)
    assert.equal(upload['fail-on-error'], 'false')
  }
  // The action can fail while it installs its reporter, before fail-on-error applies.
  for (const step of steps) {
    assert.equal(step['continue-on-error'], 'true')
  }

  assert.equal(closing.length, 1)
  const carried = closing[0].carryforward.replace(/^"|"$/g, '').split(',')
  assert.deepEqual([...carried].sort(), [...flags].sort())
  assert.equal(closing[0]['fail-on-error'], 'false')
})

test('each suite names its package', () => {
  for (const suite of Object.values(SUITES)) {
    const manifest = JSON.parse(readFileSync(join(ROOT, suite.directory, 'package.json'), 'utf8'))
    assert.equal(manifest.name, suite.package)
  }
})

test('every push to main measures every suite, and no push cancels or replaces another’s run', () => {
  const main = readFileSync(join(ROOT, '.github/workflows/coverage-main.yml'), 'utf8')
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')

  assert.match(main, /^on:\n {2}push:\n {4}branches: \[main\]\n/m)
  // A concurrency group would cancel a run in progress or drop a queued one.
  assert.doesNotMatch(main, /concurrency:/)
  assert.match(
    main,
    /uses: \.\/\.github\/workflows\/coverage\.yml\n {4}with:\n {6}frontend: true\n {6}intake: true\n {6}draft: false\n/,
  )
  // One build per event: ci.yml measures pull requests only.
  assert.match(
    ci,
    /^ {2}coverage:\n {4}name: Coverage\n {4}needs: changes\n {4}if: \$\{\{ github\.event_name == 'pull_request' \}\}$/m,
  )
})
