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

const { RUNS, coveragePart } = require('../test-budgets/vitest-projects.cjs')
const collector = require('../test-coverage/collect.cjs')
const { COVERAGE_DIRECTORY, coverageConfig } = require('../test-coverage/config.cjs')
const {
  endsMidRecord,
  lcovTotals,
  mergedReport,
  mergedTotals,
} = require('../test-coverage/lcov.cjs')
const { parseArguments, runArguments } = require('../test-coverage/run.cjs')
const {
  FRONTEND_DEADLINES,
  GROUPS,
  JOBS,
  MEASURED,
  SUITES,
  flagOf,
  measuredLevels,
} = require('../test-coverage/runs.cjs')
const { coverageGlobs } = require('../test-obligations/inventory.cjs')
const { LEVELS } = require('../test-obligations/levels.cjs')
const { DECLARED_EMPTY } = require('../test-placement/vitest-collection.cjs')

const { collect, collectLevel, exitCode, renderSummary, uploadOutputs } = collector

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

test('several reports merge into one that sums each line, function and branch', () => {
  const merged = mergedReport([UNIT_LEVEL, OTHER_LEVEL])

  assert.deepEqual(merged.split('\n'), [
    'TN:',
    'SF:src/a.ts',
    'FN:1,f',
    'FN:3,g',
    'FNF:2',
    'FNH:1',
    'FNDA:4,f',
    'FNDA:0,g',
    'DA:1,3',
    'DA:2,1',
    'DA:3,5',
    'DA:4,0',
    'LF:4',
    'LH:3',
    'BRDA:1,0,0,1',
    'BRDA:1,0,1,0',
    'BRF:2',
    'BRH:1',
    'end_of_record',
    'TN:',
    'SF:src/b.ts',
    'FNF:0',
    'FNH:0',
    'DA:1,1',
    'LF:1',
    'LH:1',
    'BRF:0',
    'BRH:0',
    'end_of_record',
    '',
  ])
  // Its own summary records say what merging the reports says.
  const { files, ...counts } = mergedTotals([UNIT_LEVEL, OTHER_LEVEL])
  assert.deepEqual(lcovTotals(merged), { files, ...counts })
  // Lines come out in number order, and merging one report with itself doubles only the hits.
  const unordered = 'SF:src/a.ts\nDA:10,1\nDA:9,0\nend_of_record\n'
  assert.match(mergedReport([unordered, unordered]), /DA:9,0\nDA:10,2\n/)
  assert.equal(mergedReport([]), '')
  assert.equal(mergedReport(['SF:src/c.ts\nDA:1,1\n']), '')
})

/** A coverage directory holding the named parts, each `<suite>/<level>/<part>` with its report. */
function coverageDirectory(t, parts) {
  const directory = mkdtempSync(join(tmpdir(), 'coverage-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const [part, text] of Object.entries(parts)) {
    mkdirSync(join(directory, part), { recursive: true })
    writeFileSync(join(directory, part, 'lcov.info'), text)
  }
  return directory
}

test('a level’s parts merge into its report, which is written only when every part left one', (t) => {
  const directory = coverageDirectory(t, {
    'frontend/unit/unit': UNIT_LEVEL,
    'frontend/unit/unit-dom': OTHER_LEVEL,
    'frontend/unit/component': UNIT_LEVEL,
    'contracts/unit/tests': UNIT_LEVEL,
    // What a run that collected nothing can leave, and a record cut off before its end.
    'test-kit/unit/tests': 'TN:\n',
    'media-decoder/other/tests': 'TN:\nSF:src/a.ts\nLF:3\n',
    'frontend/other/policy': UNIT_LEVEL,
    'frontend/other/feature': UNIT_LEVEL,
  })
  const report = (level) => join(directory, level, 'lcov.info')

  const frontend = collectLevel(directory, 'frontend', 'unit')
  assert.deepEqual(frontend.missing, [])
  assert.deepEqual(frontend.totals, lcovTotals(mergedReport([UNIT_LEVEL, OTHER_LEVEL, UNIT_LEVEL])))
  assert.equal(readFileSync(report('frontend/unit'), 'utf8'), frontend.text)
  assert.match(frontend.text, /DA:1,5\n/)

  assert.equal(collectLevel(directory, 'contracts', 'unit').totals.lines.hit, 2)
  assert.deepEqual(collectLevel(directory, 'contracts', 'other'), {
    text: null,
    totals: null,
    missing: ['tests'],
    found: 0,
  })
  assert.deepEqual(collectLevel(directory, 'test-kit', 'unit').missing, ['tests'])
  assert.deepEqual(collectLevel(directory, 'media-decoder', 'other').missing, ['tests'])

  // One part short: nothing is written, and a report left by an earlier run goes.
  writeFileSync(report('frontend/other'), TWO_FILES)
  const partly = collectLevel(directory, 'frontend', 'other')
  assert.deepEqual([partly.missing, partly.found], [['scripts'], 2])
  assert.equal(existsSync(report('frontend/other')), false)
})

test('collecting gives each level its outcome and each suite its totals over its levels', (t) => {
  const directory = coverageDirectory(t, {
    'contracts/unit/tests': UNIT_LEVEL,
    'contracts/other/tests': OTHER_LEVEL,
    'test-kit/unit/tests': UNIT_LEVEL,
  })
  const outcomes = { 'contracts unit': 'passed', 'contracts other': 'failed' }
  const { results, suiteTotals } = collect(
    directory,
    ['contracts', 'test-kit', 'media-decoder'],
    (suite, level) => outcomes[`${suite} ${level}`] ?? 'skipped',
  )

  assert.deepEqual(
    results.map(({ suite, level, outcome, totals }) => [suite, level, outcome, totals !== null]),
    [
      ['contracts', 'unit', 'passed', true],
      ['contracts', 'other', 'failed', true],
      ['test-kit', 'unit', 'skipped', true],
      ['test-kit', 'other', 'skipped', false],
      ['media-decoder', 'unit', 'skipped', false],
      ['media-decoder', 'other', 'skipped', false],
    ],
  )
  assert.deepEqual(suiteTotals.contracts, mergedTotals([UNIT_LEVEL, OTHER_LEVEL]))
  assert.deepEqual(suiteTotals['test-kit'], mergedTotals([UNIT_LEVEL]))
  assert.equal(Object.hasOwn(suiteTotals, 'media-decoder'), false)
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

test('every script that measures a level runs exactly that level’s projects', () => {
  for (const [suite, levels] of Object.entries(MEASURED)) {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, SUITES[suite].directory, 'package.json'), 'utf8'),
    )
    for (const [level, { job, runs }] of Object.entries(levels)) {
      assert.ok(Object.hasOwn(JOBS, job), `${suite} ${level}: ${job}`)
      for (const run of runs.filter((candidate) => candidate.script)) {
        // The Vitest run comes first; the test kit's file on the built-in runner follows it.
        const [vitest] = manifest.scripts[run.script].split(' && ')
        const projects = [...vitest.matchAll(/--project (\S+)/g)].map((match) => match[1])
        assert.match(vitest, /^vitest run( --project \S+)+$/, `${suite} ${run.script}`)
        assert.deepEqual(projects, LEVELS[suite][level], `${suite} ${run.script}`)
      }
    }
  }
})

test('the frontend’s test job makes one run for each project, each one part of one level', () => {
  const parts = RUNS.map((projects) => coveragePart('/c', projects))
  const measured = Object.entries(MEASURED.frontend).flatMap(([level, { runs }]) =>
    runs.map(({ part, project }) => {
      assert.equal(part, project)
      return join('/c', 'frontend', level, part)
    }),
  )

  assert.deepEqual([...parts].sort(), [...measured].sort())
  assert.equal(new Set(parts).size, parts.length)
  // A project declared empty is not run, so its level would never get its report.
  assert.deepEqual([...DECLARED_EMPTY], [])
  assert.throws(() => coveragePart('/c', ['component', 'feature']), /is not one measured run/)
  assert.throws(() => coveragePart('/c', ['nope']), /is not one measured run/)
})

test('a run measures coverage only when it is given a directory for its report', () => {
  const off = coverageConfig('contracts', {})
  assert.equal(off.enabled, false)
  assert.equal(Object.hasOwn(off, 'reportsDirectory'), false)

  const on = coverageConfig('contracts', { [COVERAGE_DIRECTORY]: '/c/contracts/unit/tests' })
  assert.equal(on.enabled, true)
  assert.equal(on.reportsDirectory, '/c/contracts/unit/tests')
  // Vitest would otherwise empty whatever directory the environment named.
  assert.equal(on.clean, false)
  assert.deepEqual({ include: on.include, exclude: on.exclude }, coverageGlobs('contracts'))
  assert.equal(COVERAGE_DIRECTORY, 'TEST_COVERAGE_DIR')
})

test('no suite names selects every suite, and named suites keep the table’s order', () => {
  assert.deepEqual(parseArguments([]), { suites: Object.keys(SUITES), summaryFile: null })
  assert.deepEqual(parseArguments(['intake-server', 'contracts']).suites, [
    'contracts',
    'intake-server',
  ])
  assert.deepEqual(parseArguments(['frontend', 'frontend']).suites, ['frontend'])
})

test('the summary file is read, and a bad argument is refused', () => {
  const parsed = parseArguments(['--summary-file', 'out.md', 'frontend'])
  assert.equal(parsed.summaryFile, 'out.md')
  assert.deepEqual(parsed.suites, ['frontend'])

  assert.throws(() => parseArguments(['backend']), /unknown suite backend/)
  assert.throws(() => parseArguments(['--summary-file']), /--summary-file needs a path/)
  assert.throws(() => parseArguments(['--summary-file', '--nope']), /--summary-file needs a path/)
  assert.throws(() => parseArguments(['--nope']), /unknown option --nope/)
})

test('a measured run is its package’s script, or one frontend project with longer deadlines', () => {
  assert.deepEqual(runArguments('contracts', { part: 'tests', script: 'test:other' }), [
    '--filter',
    '@invimport/contracts',
    'run',
    'test:other',
  ])
  assert.deepEqual(runArguments('frontend', { part: 'feature', project: 'feature' }), [
    '--filter',
    '@invimport/frontend',
    'exec',
    'vitest',
    'run',
    '--project',
    'feature',
    ...FRONTEND_DEADLINES,
  ])
})

test('the Coverage job is given every measuring job’s result and each group’s selection', () => {
  const jobs = ['frontend=success', 'packages=failure', 'intake-unit=cancelled', 'intake-policy=']
  const given = [
    ...jobs.flatMap((job) => ['--job', job]),
    ...['frontend=true', 'intake=false'].flatMap((group) => ['--selected', group]),
  ]
  const files = ['--summary-file', 'out.md', '--github-output', 'out.txt']

  assert.deepEqual(collector.parseArguments([...given, ...files]), {
    outcomes: {
      frontend: 'passed',
      packages: 'failed',
      'intake-unit': 'cancelled',
      'intake-policy': 'skipped',
    },
    summaryFile: 'out.md',
    githubOutput: 'out.txt',
    downloaded: true,
  })
  for (const outcome of ['failure', 'cancelled', 'skipped']) {
    assert.equal(collector.parseArguments([...given, '--download', outcome]).downloaded, false)
  }
  assert.equal(collector.parseArguments([...given, '--download', 'success']).downloaded, true)
  assert.throws(() => collector.parseArguments([...given, '--download', '']), /unknown argument/)
  assert.throws(() => collector.parseArguments(given.slice(2)), /nothing given for frontend/)
  assert.throws(() => collector.parseArguments(given.slice(0, -2)), /nothing given for intake/)
  assert.throws(() => collector.parseArguments(['--job', 'frontend=green']), /--job needs/)
  assert.throws(() => collector.parseArguments(['--job', 'backend=success']), /--job needs/)
  assert.throws(() => collector.parseArguments(['--job', 'success']), /--job needs/)
  assert.throws(() => collector.parseArguments(['--selected', 'intake=yes']), /--selected needs/)
  assert.throws(() => collector.parseArguments(['--selected', 'backend=true']), /--selected needs/)
  assert.throws(() => collector.parseArguments(['--nope', 'x']), /unknown argument --nope/)
})

test('a selected job with no result is unknown, not skipped', () => {
  const outcomes = (frontend, intake, result) =>
    collector.parseArguments([
      ...Object.keys(JOBS).flatMap((job) => ['--job', `${job}=${result}`]),
      ...['--selected', `frontend=${frontend}`, '--selected', `intake=${intake}`],
    ]).outcomes

  // What a workflow that failed to hand on a result would give, and a skip GitHub reports.
  for (const result of ['', 'skipped']) {
    assert.deepEqual(outcomes(true, false, result), {
      frontend: 'unknown',
      packages: 'skipped',
      'intake-unit': 'skipped',
      'intake-policy': 'skipped',
    })
    assert.deepEqual(Object.values(outcomes(false, true, result)), [
      'skipped',
      'unknown',
      'unknown',
      'unknown',
    ])
  }
  // A result is taken as given whatever the selection says.
  assert.equal(outcomes(false, false, 'success').frontend, 'passed')
  assert.deepEqual(GROUPS, ['frontend', 'intake'])
})

const TOTALS = lcovTotals(TWO_FILES)

/** One level's result as the collector gives it; a level with totals has every part. */
function result(suite, level, outcome, totals, missing = totals === null ? ['tests'] : []) {
  const found = MEASURED[suite][level].runs.length - missing.length

  return { suite, level, outcome, totals, missing, found }
}

test('the summary has a row per level, a row per suite and a total over the suites', () => {
  const summary = renderSummary(
    [
      result('contracts', 'unit', 'passed', TOTALS),
      result('contracts', 'other', 'passed', TOTALS),
      result('test-kit', 'unit', 'passed', TOTALS),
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
  assert.doesNotMatch(summary, /figures are incomplete|No report|No result|Reports found|Not run/)
})

test('the summary opens by naming each unit level that was not measured, and why', () => {
  const summary = renderSummary(
    [
      result('frontend', 'unit', 'failed', TOTALS),
      result('frontend', 'other', 'passed', TOTALS),
      result('contracts', 'unit', 'cancelled', null),
      result('test-kit', 'unit', 'skipped', null),
      result('media-decoder', 'unit', 'passed', null),
      result('intake-server', 'unit', 'unknown', null),
      // Only the unit level is the written-lines rule's, so another level is not named here.
      result('intake-server', 'other', 'failed', TOTALS),
    ],
    { frontend: TOTALS },
  )
  assert.ok(
    summary.startsWith(
      [
        '### Coverage',
        '',
        'Unit level not measured, so the written-lines rule leaves it out: frontend (its job failed), contracts (its job was cancelled), test-kit (the changed paths did not select it), media-decoder (it left no report), intake-server (its job has no result).',
        '',
        '| Suite | Level | Tests | Files | Lines | Functions | Branches |',
      ].join('\n'),
    ),
    summary,
  )

  const measured = renderSummary([result('contracts', 'unit', 'passed', TOTALS)], {})
  assert.doesNotMatch(measured, /not measured/)

  // A job that passed is not blamed for a download that failed, and a level with several parts
  // names the ones that left nothing.
  const passed = [
    result('contracts', 'unit', 'passed', null, []),
    result('frontend', 'unit', 'passed', null, ['unit-dom']),
  ]
  const undelivered = renderSummary(passed, {}, { downloaded: false })
  assert.match(
    undelivered,
    /out: contracts \(the reports were not all downloaded\), frontend \(the reports were not all downloaded\)\.\n/,
  )
  // Below the table too: only the part that did not arrive is called missing.
  assert.match(undelivered, /\| contracts \| unit \| passed \| not read \|/)
  assert.match(undelivered, /\nNo report from frontend \(unit: unit-dom\)\.\n/)
  assert.match(renderSummary(passed.slice(1), {}), /out: frontend \(no report from unit-dom\)\.\n/)
})

test('levels whose tests did not pass, that left no report, or that did not run are named', () => {
  const summary = renderSummary(
    [
      result('frontend', 'unit', 'failed', TOTALS),
      result('frontend', 'other', 'failed', null, ['feature']),
      result('contracts', 'other', 'cancelled', null),
      result('test-kit', 'unit', 'skipped', null),
      result('test-kit', 'other', 'skipped', null),
    ],
    { frontend: TOTALS },
  )

  assert.match(summary, /\| frontend \| unit \| failed \| 2 \|/)
  assert.match(summary, /\| frontend \| other \| failed \| no report \| – \| – \| – \|/)
  assert.match(summary, /\| contracts \| other \| cancelled \| no report \| – \| – \| – \|/)
  assert.match(
    summary,
    /Tests did not pass in frontend \(unit\), frontend \(other: feature\), contracts \(other\); those figures are incomplete\./,
  )
  // A level with several parts names the ones that left nothing.
  assert.match(summary, /No report from frontend \(other: feature\), contracts \(other\)\./)
  // A level that did not run has no row.
  assert.doesNotMatch(summary, /\| test-kit \|/)
  assert.match(summary, /Not run here: test-kit \(unit\), test-kit \(other\)\./)
  assert.doesNotMatch(summary, /No result|Reports found/)
  // The total counts only the suite that reported.
  assert.match(summary, /\| \*\*Total\*\* \|  \|  \| 2 \| 60\.0% \(3\/5\)/)
})

test('a result that is missing, and a report from a job said not to have run, are named', () => {
  const summary = renderSummary([
    result('frontend', 'unit', 'unknown', TOTALS),
    result('contracts', 'unit', 'skipped', TOTALS),
    result('contracts', 'other', 'skipped', null),
  ])

  assert.match(summary, /\| frontend \| unit \| unknown \| 2 \|/)
  assert.match(summary, /No result for frontend \(unit\), whose job the changed paths selected\./)
  assert.match(summary, /Reports found for contracts \(unit\), whose job is reported as not run\./)
  assert.match(summary, /Not run here: contracts \(unit\), contracts \(other\)\./)
})

test('a count of zero found shows a dash, not a division by zero', () => {
  const empty = lcovTotals('')
  const summary = renderSummary([result('contracts', 'unit', 'passed', empty)])

  assert.match(summary, /\| contracts \| unit \| passed \| 0 \| – \| – \| – \|/)
})

test('reports and results that disagree always fail; failed tests fail only the caller that ran them', () => {
  const passed = result('contracts', 'unit', 'passed', TOTALS)
  const failed = result('contracts', 'unit', 'failed', TOTALS)
  const failedEarly = result('contracts', 'unit', 'failed', null)
  const skipped = result('contracts', 'unit', 'skipped', null)
  const disagreements = [
    // Its tests passed and it left no report.
    result('contracts', 'unit', 'passed', null),
    // The paths selected its job, and no result came for it, with a report or without.
    result('contracts', 'unit', 'unknown', TOTALS),
    result('contracts', 'unit', 'unknown', null),
    // Its job is said not to have run, and a report is there: whole, or one part of several.
    result('contracts', 'unit', 'skipped', TOTALS),
    result('frontend', 'unit', 'skipped', null, ['unit']),
  ]

  for (const failOnTests of [false, true]) {
    assert.equal(exitCode([passed, skipped], { failOnTests }), 0)
    for (const disagreement of disagreements) {
      assert.equal(exitCode([passed, disagreement], { failOnTests }), 1)
    }
  }
  // In CI the test job has already failed; the Coverage job only reports it.
  assert.equal(exitCode([passed, failed, failedEarly], { failOnTests: false }), 0)
  assert.equal(
    exitCode([result('contracts', 'unit', 'cancelled', null)], { failOnTests: false }),
    0,
  )
  assert.equal(exitCode([passed, failed], { failOnTests: true }), 1)
  assert.equal(exitCode([failedEarly], { failOnTests: true }), 1)
})

test('a report that ends inside a record is cut short', () => {
  for (const whole of [TWO_FILES, UNIT_LEVEL, `${UNIT_LEVEL}TN:\n`, `${UNIT_LEVEL}\n\n`]) {
    assert.equal(endsMidRecord(whole), false)
  }
  // No final newline is still whole: the marker is all there.
  assert.equal(endsMidRecord(UNIT_LEVEL.trimEnd()), false)
  for (const cut of [
    `${UNIT_LEVEL}TN:\nSF:src/z.ts\nDA:1,1\n`,
    `${UNIT_LEVEL}SF:src/z.ts`,
    `${UNIT_LEVEL}S`,
    UNIT_LEVEL.slice(0, -5),
    TWO_FILES.slice(0, -5),
    'SF:src/a.ts\n',
    // The marker counts only as a whole line, not inside a function's name.
    `${UNIT_LEVEL}SF:src/z.ts\nFN:1,end_of_record`,
    `${UNIT_LEVEL}SF:src/z.ts\nFN:1,end_of_record\n`,
  ]) {
    assert.equal(endsMidRecord(cut), true, JSON.stringify(cut.slice(-20)))
  }
})

// The rule: a level is uploaded only when its job passed, every part is whole and the parts
// were all downloaded. Each row damages one of those and names what the job then does.
const WHOLE = { 'contracts/unit/tests': TWO_FILES }
const DAMAGED = [
  { name: 'nothing damaged', parts: WHOLE, upload: true, exit: 0 },
  { name: 'the part is missing', parts: {}, report: false, upload: false, exit: 1 },
  {
    name: 'the part is empty',
    parts: { 'contracts/unit/tests': 'TN:\n' },
    report: false,
    upload: false,
    exit: 1,
  },
  {
    name: 'the part is cut inside a later record',
    parts: { 'contracts/unit/tests': TWO_FILES.slice(0, TWO_FILES.lastIndexOf('LF:2')) },
    report: false,
    upload: false,
    exit: 1,
  },
  {
    name: 'the part is cut inside its last marker',
    parts: { 'contracts/unit/tests': TWO_FILES.slice(0, -5) },
    report: false,
    upload: false,
    exit: 1,
  },
  { name: 'the job failed', parts: WHOLE, outcome: 'failed', upload: false, exit: 0 },
  { name: 'the job was cancelled', parts: WHOLE, outcome: 'cancelled', upload: false, exit: 0 },
  { name: 'the job has no result', parts: WHOLE, outcome: 'unknown', upload: false, exit: 1 },
  {
    name: 'the job is said not to have run',
    parts: WHOLE,
    outcome: 'skipped',
    upload: false,
    exit: 1,
  },
  {
    name: 'the download failed',
    parts: WHOLE,
    downloaded: false,
    report: false,
    upload: false,
    exit: 1,
  },
]

for (const row of DAMAGED) {
  const { name, parts, outcome = 'passed', downloaded = true, report = true, upload, exit } = row

  test(`a level is uploaded only when it is a whole, passed measurement: ${name}`, (t) => {
    const directory = coverageDirectory(t, parts)
    const outcomeOf = (_suite, level) => (level === 'unit' ? outcome : 'skipped')
    const { results } = collect(directory, ['contracts'], outcomeOf, { downloaded })

    // The merged report, which the upload and the under-covered report read.
    assert.equal(existsSync(join(directory, 'contracts/unit/lcov.info')), report)

    assert.equal(
      uploadOutputs(results, { downloaded }),
      `contracts-unit=${upload}\ncontracts-other=false\n`,
    )
    assert.equal(exitCode(results, { failOnTests: false, downloaded }), exit)
  })
}

test('only a level whose tests passed and whose report is whole is uploaded', () => {
  const outputs = uploadOutputs([
    result('contracts', 'unit', 'passed', TOTALS),
    result('contracts', 'other', 'failed', TOTALS),
    result('test-kit', 'unit', 'passed', null),
    result('test-kit', 'other', 'unknown', TOTALS),
    result('media-decoder', 'unit', 'skipped', TOTALS),
    result('media-decoder', 'other', 'cancelled', TOTALS),
  ])

  assert.equal(
    outputs,
    [
      'contracts-unit=true',
      'contracts-other=false',
      'test-kit-unit=false',
      'test-kit-other=false',
      'media-decoder-unit=false',
      'media-decoder-other=false',
      '',
    ].join('\n'),
  )
})

const WORKFLOWS = join(ROOT, '.github/workflows')

function workflow(name) {
  return readFileSync(join(WORKFLOWS, name), 'utf8')
}

/** One job's text: from its key to the next job's key or comment, or the end of the file. */
function jobOf(text, id) {
  const start = text.indexOf(`\n  ${id}:\n`)
  assert.notEqual(start, -1, `no job ${id}`)
  const rest = text.slice(start + 1)
  const end = rest.slice(1).search(/\n {2}(?:[a-z-]+:|# )/)
  return end === -1 ? rest : rest.slice(0, end + 1)
}

function stepsOf(job) {
  return job.split(/\n {6}- /).slice(1)
}

/** The `key: value` settings of every Coveralls step in a job, one object per step. */
function coverallsSteps(job) {
  return stepsOf(job)
    .filter((step) => step.includes('uses: coverallsapp/github-action@'))
    .map((step) =>
      Object.fromEntries([...step.matchAll(/^\s+([a-z-]+): (.+)$/gm)].map((m) => [m[1], m[2]])),
    )
}

test('every suite’s level uploads under its own flag, and the closing step carries each forward', () => {
  const steps = coverallsSteps(jobOf(workflow('ci.yml'), 'coverage'))
  const uploads = steps.filter((step) => step.parallel === 'true')
  const closing = steps.filter((step) => step['parallel-finished'] === 'true')

  const levels = measuredLevels()
  const flags = levels.map(({ suite, level }) => flagOf(suite, level))
  assert.equal(levels.length, 10)
  assert.deepEqual(uploads.map((step) => step['flag-name']).sort(), [...flags].sort())
  assert.equal(new Set(flags).size, flags.length)

  for (const { suite, level } of levels) {
    const upload = uploads.find((step) => step['flag-name'] === flagOf(suite, level))
    assert.equal(upload.file, `coverage/${suite}/${level}/lcov.info`)
    // Only a level the collector calls measured is uploaded.
    assert.equal(
      upload.if,
      `\${{ !cancelled() && steps.gather.outputs.${flagOf(suite, level)} == 'true' }}`,
    )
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

// Where each measuring job is, and the output its workflow hands the Coverage job its result in.
const MEASURING_JOBS = {
  frontend: { file: 'test.yml', id: 'frontend', called: 'test', output: 'frontend' },
  packages: { file: 'test.yml', id: 'intake-packages', called: 'test', output: 'packages' },
  'intake-unit': { file: 'intake-tests.yml', id: 'unit', called: 'intake-tests', output: 'unit' },
  'intake-policy': {
    file: 'intake-tests.yml',
    id: 'policy',
    called: 'intake-tests',
    output: 'policy',
  },
}

function escaped(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

test('each test job makes its measured runs once, each into its own part of coverage/', () => {
  assert.deepEqual(Object.keys(MEASURING_JOBS), Object.keys(JOBS))
  const measuredInWorkflows = { 'test.yml': 0, 'intake-tests.yml': 0 }

  for (const [suite, levels] of Object.entries(MEASURED)) {
    for (const [level, { job: jobName, runs }] of Object.entries(levels)) {
      const { file, id } = MEASURING_JOBS[jobName]
      const job = jobOf(workflow(file), id)
      for (const run of runs.filter((candidate) => candidate.script)) {
        const call = `pnpm --filter ${SUITES[suite].package} ${run.script}`
        const part = `coverage/${suite}/${level}/${run.part}`
        // Named beside the call on one line, or in the env of a step that makes only that call.
        const inline = new RegExp(
          `TEST_COVERAGE_DIR=\\$GITHUB_WORKSPACE/${escaped(part)} ${escaped(call)}"`,
        )
        const steps = stepsOf(job).filter(
          (step) =>
            inline.test(step) ||
            (`${step}\n`.includes(`TEST_COVERAGE_DIR: \${{ github.workspace }}/${part}\n`) &&
              step.split('pnpm --filter').length === 2 &&
              new RegExp(`${escaped(call)}(?:"|\\n)`).test(step)),
        )
        assert.equal(steps.length, 1, `${suite} ${level}: ${call}`)
        measuredInWorkflows[file] += 1
      }
    }
  }
  // No run measures that the table does not list, in these or any other workflow.
  for (const [file, expected] of Object.entries(measuredInWorkflows)) {
    assert.equal(workflow(file).split('TEST_COVERAGE_DIR').length - 1, expected, file)
  }
  for (const file of ['ci.yml', 'deep.yml', 'lint.yml', 'tier-baseline.yml']) {
    assert.doesNotMatch(workflow(file), /TEST_COVERAGE_DIR/, file)
  }
  for (const gone of ['coverage.yml', 'coverage-main.yml']) {
    assert.equal(existsSync(join(WORKFLOWS, gone)), false, gone)
  }

  // The frontend's runner is handed the directory and names each project's part itself.
  assert.match(
    jobOf(workflow('test.yml'), 'frontend'),
    /run: node tooling\/test-budgets\/vitest-projects\.cjs "\$RUNNER_TEMP\/test-reports" "\$RUNNER_TEMP\/test-reports\/vitest-projects\.json" coverage\n/,
  )
})

test('one Coverage job gathers every measuring job’s reports and result, and runs no test', () => {
  const ci = workflow('ci.yml')
  const coverage = jobOf(ci, 'coverage')

  assert.match(
    coverage,
    /^ {2}coverage:\n {4}name: Coverage\n {4}needs: \[changes, test, intake-tests\]\n/,
  )
  // It runs whatever the test jobs' results were, on pull requests and on pushes to main.
  assert.match(
    coverage,
    /if: >-\n {6}\$\{\{ !cancelled\(\) && github\.event\.pull_request\.draft != true\n/,
  )
  // Only the written-lines steps ask which event it is: a push to main has no diff to judge.
  assert.equal(coverage.split('github.event_name').length - 1, 3)
  assert.match(
    coverage,
    /uses: actions\/download-artifact@v7\n {8}id: download\n {8}continue-on-error: true\n {8}with:\n {10}pattern: coverage-part-\*\n {10}path: coverage\n {10}merge-multiple: true\n/,
  )
  // The install is for the written-lines checker, which parses source.
  assert.doesNotMatch(coverage, /vitest|--test\b|pnpm (?!install --frozen-lockfile\n)/)
  assert.equal(ci.split('uses: coverallsapp/github-action@').length - 1, 11)

  for (const [name, { file, id, called, output }] of Object.entries(MEASURING_JOBS)) {
    const variable = name.toUpperCase().replace('-', '_')
    assert.ok(coverage.includes(`--job "${name}=$${variable}"`), name)
    // The job runs exactly when its group is selected and the pull request is not a draft, so
    // the collector may take a selected group's missing result for a fault.
    const { group } = JOBS[name]
    assert.match(
      jobOf(workflow(file), id),
      new RegExp(
        `\\n {4}if: \\$\\{\\{ inputs\\.${group} && !inputs\\.draft(?: && !inputs\\.baseline)? \\}\\}\\n`,
      ),
      `${name}: when it runs`,
    )
    assert.match(
      jobOf(ci, called),
      new RegExp(
        `\\n {6}${group}: \\$\\{\\{ needs\\.changes\\.outputs\\.${group} == 'true' \\}\\}\\n`,
      ),
      `${name}: its group's selection`,
    )
    assert.ok(
      coverage.includes(`${variable}: \${{ needs.${called}.outputs.${output} }}\n`),
      `${name}: its result`,
    )
    const text = workflow(file)
    assert.match(
      text,
      new RegExp(
        `\\n {6}${output}:\\n {8}description: [^\\n]+\\n {8}value: \\$\\{\\{ jobs\\.${id}\\.result \\}\\}\\n`,
      ),
      `${name}: ${file} hands on its result`,
    )
    // Each job keeps its parts under a name the Coverage job's pattern matches, and a rerun
    // replaces them. A failed upload does not fail the test job.
    assert.match(
      jobOf(text, id),
      new RegExp(
        `continue-on-error: true\\n {8}uses: actions/upload-artifact@v6\\n {8}with:\\n {10}name: coverage-part-${name}\\n {10}path: coverage/\\n {10}if-no-files-found: warn\\n {10}overwrite: true\\n`,
      ),
      `${name}: its artifact`,
    )
  }
  for (const group of GROUPS) {
    const variable = `SELECTED_${group.toUpperCase()}`
    assert.ok(coverage.includes(`--selected "${group}=$${variable}"`), group)
    assert.ok(
      coverage.includes(`${variable}: \${{ needs.changes.outputs.${group} == 'true' }}\n`),
      `${group}: its selection`,
    )
  }
  // The upload steps read the collector's verdicts, which it writes before it exits.
  assert.match(coverage, /name: Gather the reports\n {8}id: gather\n/)
  assert.ok(coverage.includes('--github-output "$GITHUB_OUTPUT"'))
  // A download that failed may have left a report cut short, so the collector is told.
  assert.ok(coverage.includes('DOWNLOAD: ${{ steps.download.outcome }}\n'))
  assert.ok(coverage.includes('--download "$DOWNLOAD"'))
  // The gathered reports are kept under a name the pattern does not match.
  assert.match(
    coverage,
    /continue-on-error: true\n {8}uses: actions\/upload-artifact@v6\n {8}with:\n {10}name: coverage-report\n {10}path: coverage\/\n/,
  )
})
