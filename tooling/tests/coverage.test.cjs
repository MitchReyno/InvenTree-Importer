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
  lcovTotals,
  parseArguments,
  readTotals,
  renderSummary,
} = require('../test-coverage/run.cjs')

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

test('a suite’s totals are read from its report; a missing or empty report is null', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'coverage-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(join(directory, 'contracts'))
  writeFileSync(join(directory, 'contracts/lcov.info'), TWO_FILES)

  assert.equal(readTotals(directory, 'contracts').lines.hit, 3)
  assert.equal(readTotals(directory, 'frontend'), null)

  // What Node's lcov reporter leaves when a run collected nothing.
  mkdirSync(join(directory, 'test-kit'))
  writeFileSync(join(directory, 'test-kit/lcov.info'), 'TN:\n')
  assert.equal(readTotals(directory, 'test-kit'), null)
  assert.equal(existsSync(join(directory, 'test-kit/lcov.info')), false)

  // A record cut off before its end is not a counted file.
  mkdirSync(join(directory, 'media-decoder'))
  writeFileSync(join(directory, 'media-decoder/lcov.info'), 'TN:\nSF:src/a.ts\nLF:3\n')
  assert.equal(readTotals(directory, 'media-decoder'), null)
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

test('the summary has a row per suite and a total over the suites that reported', () => {
  const summary = renderSummary([
    { suite: 'contracts', passed: true, totals: TOTALS },
    { suite: 'test-kit', passed: true, totals: TOTALS },
  ])
  const lines = summary.split('\n')

  assert.ok(lines.includes('| contracts | passed | 2 | 60.0% (3/5) | 33.3% (1/3) | 33.3% (2/6) |'))
  assert.ok(lines.includes('| **Total** |  | 4 | 60.0% (6/10) | 33.3% (2/6) | 33.3% (4/12) |'))
  assert.doesNotMatch(summary, /figures are incomplete/)
})

test('a failed suite and a suite without a report are named below the table', () => {
  const summary = renderSummary([
    { suite: 'frontend', passed: false, totals: TOTALS },
    { suite: 'contracts', passed: false, totals: null },
  ])

  assert.match(summary, /\| frontend \| failed \| 2 \|/)
  assert.match(summary, /\| contracts \| failed \| no report \| – \| – \| – \|/)
  assert.match(summary, /Tests failed under coverage in frontend, contracts/)
  assert.match(summary, /No report from contracts/)
  // The total counts only the suite that reported.
  assert.match(summary, /\| \*\*Total\*\* \|  \| 2 \| 60\.0% \(3\/5\)/)
})

test('a count of zero found shows a dash, not a division by zero', () => {
  const empty = lcovTotals('')
  const summary = renderSummary([{ suite: 'contracts', passed: true, totals: empty }])

  assert.match(summary, /\| contracts \| passed \| 0 \| – \| – \| – \|/)
})

test('failed tests fail the run unless tolerated; a missing report always fails it', () => {
  const passed = { suite: 'contracts', passed: true, totals: TOTALS }
  const failed = { suite: 'frontend', passed: false, totals: TOTALS }
  const missing = { suite: 'test-kit', passed: true, totals: null }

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

test('every suite uploads under its own flag, and the closing step carries each one forward', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/coverage.yml'), 'utf8')
  const steps = coverallsSteps(workflow)
  const uploads = steps.filter((step) => step.parallel === 'true')
  const closing = steps.filter((step) => step['parallel-finished'] === 'true')

  const suiteFlags = Object.values(SUITES).map((suite) => suite.flag)
  assert.deepEqual(uploads.map((step) => step['flag-name']).sort(), [...suiteFlags].sort())
  assert.equal(new Set(suiteFlags).size, suiteFlags.length)

  for (const [name, suite] of Object.entries(SUITES)) {
    const upload = uploads.find((step) => step['flag-name'] === suite.flag)
    assert.equal(upload.file, `coverage/${name}/lcov.info`)
    assert.equal(upload['base-path'], suite.directory)
    assert.equal(upload['fail-on-error'], 'false')
  }
  // The action can fail while it installs its reporter, before fail-on-error applies.
  for (const step of steps) {
    assert.equal(step['continue-on-error'], 'true')
  }

  assert.equal(closing.length, 1)
  const carried = closing[0].carryforward.replace(/^"|"$/g, '').split(',')
  assert.deepEqual([...carried].sort(), [...suiteFlags].sort())
  assert.equal(closing[0]['fail-on-error'], 'false')
})

test('each suite’s script exists in its package and writes to the suite’s report directory', () => {
  for (const [name, suite] of Object.entries(SUITES)) {
    const manifest = JSON.parse(readFileSync(join(ROOT, suite.directory, 'package.json'), 'utf8'))
    assert.equal(manifest.name, suite.package)
    const script = manifest.scripts[suite.script]
    assert.ok(script, `${name} has no ${suite.script} script`)
    if (name !== 'frontend') {
      // The built-in runner's lcov reporter, or Vitest's report directory.
      const destinations = [
        `--test-reporter-destination=$COVERAGE_DIR/${name}/lcov.info`,
        `--coverage.reportsDirectory=$COVERAGE_DIR/${name}`,
      ]
      assert.ok(
        destinations.some((destination) => script.includes(destination)),
        `${name} ${suite.script} does not write coverage/${name}/lcov.info`,
      )
    }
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
