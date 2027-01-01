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

const { spawnSync } = require('node:child_process')

const { RUNS, coveragePart, isMeasured } = require('../test-budgets/vitest-projects.cjs')
const collector = require('../test-coverage/collect.cjs')
const { COVERAGE_DIRECTORY, coverageConfig } = require('../test-coverage/config.cjs')
const {
  DEFAULT_KINDS,
  KINDS,
  VARIABLE,
  describeKinds,
  kindOutputs,
  parseKinds,
  forDeepRun,
  readKindList,
} = require('../test-coverage/kinds.cjs')
const {
  endsMidRecord,
  lcovTotals,
  mergedReport,
  mergedTotals,
} = require('../test-coverage/lcov.cjs')
const { parseArguments, runArguments, runEnvironment } = require('../test-coverage/run.cjs')
const {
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
    'frontend/unit/component-1': UNIT_LEVEL,
    'frontend/unit/component-2': OTHER_LEVEL,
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
  assert.deepEqual(
    frontend.totals,
    lcovTotals(mergedReport([UNIT_LEVEL, OTHER_LEVEL, UNIT_LEVEL, OTHER_LEVEL])),
  )
  assert.equal(readFileSync(report('frontend/unit'), 'utf8'), frontend.text)
  assert.match(frontend.text, /DA:1,6\n/)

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
  const NOT_MEASURED = { contracts: ['deep'] }
  for (const [suite, levels] of Object.entries(LEVELS)) {
    // A tier that only CI runs names its projects in the table of runs.
    const tiers = Object.values(MEASURED[suite]).flatMap((level) => level.projects ?? [])
    const measured = [...levels.unit, ...levels.other, ...tiers]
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
    for (const [level, { job, runs, ciOnly, projects: tierProjects }] of Object.entries(levels)) {
      assert.ok(Object.hasOwn(JOBS, job), `${suite} ${level}: ${job}`)
      if (ciOnly) {
        // A tier's runs are its shards: each runs one of the tier's projects. A sharded run
        // goes through the duration assignment; the serial run stays one Vitest project.
        const seen = new Set()
        for (const run of runs) {
          const [command] = manifest.scripts[run.script].split(' && ')
          if (run.shard) {
            const project = run.script === 'test:pg' ? 'integration' : 'functional'
            assert.equal(
              command,
              `node scripts/run-duration-shard.cjs ${project}`,
              `${suite} ${run.script}: its shard`,
            )
            seen.add(project)
            continue
          }
          const projects = [...command.matchAll(/--project (\S+)/g)].map((match) => match[1])
          assert.equal(projects.length, 1, `${suite} ${run.script}`)
          seen.add(projects[0])
          assert.equal(
            command.includes('run-duration-shard'),
            false,
            `${suite} ${run.script}: its shard`,
          )
        }
        assert.deepEqual([...seen].sort(), [...tierProjects].sort(), `${suite} ${level}`)
        assert.equal(new Set(runs.map((run) => run.part)).size, runs.length, `${suite} ${level}`)
        continue
      }
      assert.equal(tierProjects, undefined, `${suite} ${level}: its projects are the table's`)
      for (const run of runs.filter((candidate) => candidate.script)) {
        // The Vitest run comes first; the test kit's file on the built-in runner follows it.
        const [vitest] = manifest.scripts[run.script].split(' && ')
        const projects = [...vitest.matchAll(/--project (\S+)/g)].map((match) => match[1])
        // A run split into shards takes its shard from the environment, and runs whole without one.
        const command = run.shard
          ? /^vitest run( --project \S+)+ \$\{TEST_SHARD:\+--shard=\$TEST_SHARD\}$/
          : /^vitest run( --project \S+)+$/
        assert.match(vitest, command, `${suite} ${run.script}`)
        assert.deepEqual(projects, LEVELS[suite][level], `${suite} ${run.script}`)
      }
    }
  }
})

test('the frontend’s test job makes one run for each project, each one part of one level', () => {
  // The component job runs as shards, so its run is one part for each.
  const parts = RUNS.flatMap((projects) =>
    projects[0] === 'component'
      ? ['1/2', '2/2'].map((shard) => coveragePart('/c', projects, shard))
      : [coveragePart('/c', projects)],
  )
  const measured = Object.entries(MEASURED.frontend).flatMap(([level, { runs }]) =>
    runs.map(({ part, project, shard }) => {
      assert.equal(part, shard ? `${project}-${shard.split('/')[0]}` : project)
      return join('/c', 'frontend', level, part)
    }),
  )

  assert.deepEqual([...parts].sort(), [...measured].sort())
  assert.equal(new Set(parts).size, parts.length)
  // A project declared empty is not run, so its level would never get its report.
  assert.deepEqual([...DECLARED_EMPTY], [])
  assert.throws(() => coveragePart('/c', ['component', 'feature']), /is not one measured run/)
  assert.throws(() => coveragePart('/c', ['nope']), /is not one measured run/)
  // Half a project, or a whole one that is measured in halves, is no part of the level.
  assert.throws(() => coveragePart('/c', ['unit'], '1/2'), /frontend unit 1\/2 is not one/)
  assert.throws(() => coveragePart('/c', ['component']), /is not one measured run/)
  assert.throws(() => coveragePart('/c', ['component'], '1/3'), /is not one measured run/)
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

test('a local run of one shard names it: to a script by its environment, to a project by argument', () => {
  const [, second] = MEASURED['intake-server'].unit.runs
  const environment = runEnvironment('intake-server', 'unit', second, { PATH: '/bin' })
  assert.equal(environment.TEST_SHARD, '2/2')
  assert.equal(environment.PATH, '/bin')
  assert.ok(environment[COVERAGE_DIRECTORY].endsWith('coverage/intake-server/unit/shard-2'))
  const policy = runEnvironment(
    'intake-server',
    'other',
    MEASURED['intake-server'].other.runs[0],
    {},
  )
  assert.equal(Object.hasOwn(policy, 'TEST_SHARD'), false)

  const component = MEASURED.frontend.unit.runs.filter(({ project }) => project === 'component')
  assert.deepEqual(
    component.map((run) => runArguments('frontend', run).at(-1)),
    ['--shard=1/2', '--shard=2/2'],
  )
  assert.equal(runEnvironment('frontend', 'unit', component[0], {}).TEST_SHARD, undefined)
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

test('a measured run is its package’s script, or one frontend project', () => {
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
  ])
})

test('the Coverage job is given every measuring job’s result and each group’s selection', () => {
  const jobs = [
    'frontend=success',
    'packages=failure',
    'intake-unit=cancelled',
    'intake-policy=',
    'intake-integration=success',
    'intake-functional=skipped',
  ]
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
      'intake-integration': 'passed',
      'intake-functional': 'skipped',
    },
    summaryFile: 'out.md',
    githubOutput: 'out.txt',
    downloaded: true,
    // Not told which kinds are on, the collector takes every kind as on.
    kinds: null,
    unknownKinds: [],
  })
  const switched = collector.parseArguments([
    ...given,
    ...['--kinds', '["unit","integration"]', '--unknown-kinds', '["untegration"]'],
  ])
  assert.deepEqual(switched.kinds, ['unit', 'integration'])
  assert.deepEqual(switched.unknownKinds, ['untegration'])
  assert.deepEqual(collector.parseArguments([...given, '--kinds', '[]']).kinds, [])
  assert.throws(
    () => collector.parseArguments([...given, '--kinds', '["unit","smoke"]']),
    /--kinds names no such kind: smoke/,
  )
  for (const bad of ['', 'unit', '{"unit":true}', '[1]']) {
    assert.throws(() => collector.parseArguments([...given, '--kinds', bad]), /--kinds needs/)
    assert.throws(
      () => collector.parseArguments([...given, '--unknown-kinds', bad]),
      /--unknown-kinds needs/,
    )
  }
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
      'intake-integration': 'skipped',
      'intake-functional': 'skipped',
    })
    assert.deepEqual(Object.values(outcomes(false, true, result)), [
      'skipped',
      'unknown',
      'unknown',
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
  assert.equal(levels.length, 12)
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
  // A tier's shards are one matrix job; the functional job takes the integration job's steps.
  'intake-integration': {
    file: 'intake-tests.yml',
    id: 'integration',
    called: 'intake-tests',
    output: 'integration',
    group: 'pg',
  },
  'intake-functional': {
    file: 'intake-tests.yml',
    id: 'functional',
    called: 'intake-tests',
    output: 'functional',
    group: 'functional',
  },
}

/** The directory a step names for a run's report when the run's kind is switched on. */
function whenOn(level, path) {
  return `\${{ contains(fromJSON(inputs.coverage-kinds), '${level}') && format('{0}/${path}', github.workspace) || '' }}`
}

// The one step both tiers' shards share: it names the shard's own part of its tier's level.
const SHARD_DIRECTORY =
  "TEST_COVERAGE_DIR: ${{ !inputs.baseline && contains(fromJSON(inputs.coverage-kinds), matrix.tier.level) && format('{0}/coverage/intake-server/{1}/{2}', github.workspace, matrix.tier.level, matrix.tier.part) || '' }}\n"

function escaped(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

test('each test job makes its measured runs once, each into its own part of coverage/', () => {
  assert.deepEqual(Object.keys(MEASURING_JOBS), Object.keys(JOBS))
  const measuredInWorkflows = { 'test.yml': 0, 'intake-tests.yml': 0 }

  for (const [suite, levels] of Object.entries(MEASURED)) {
    for (const [level, { job: jobName, runs, ciOnly }] of Object.entries(levels)) {
      const { file, id, group } = MEASURING_JOBS[jobName]
      const job = jobOf(workflow(file), id)
      if (ciOnly) {
        // Each shard is a row of its job's matrix, which names the shard's level and part.
        for (const run of runs) {
          const label = run.shard ?? run.part
          const row = `{ label: '${label}', script: '${run.script}', shard: '${run.shard ?? ''}', group: '${group}', level: '${level}', part: '${run.part}' }\n`
          assert.equal(job.split(row).length - 1, 1, row)
        }
        assert.equal(job.split(`level: '${level}'`).length - 1, runs.length, `${suite} ${level}`)
        assert.equal(job.split("level: '").length - 1, runs.length, `${suite} ${level}`)
        continue
      }
      if (runs.every((run) => run.script && run.shard)) {
        // One step for every shard: the matrix numbers them, and each names its part by number.
        const numbers = runs.map((_, index) => index + 1).join(', ')
        assert.ok(job.includes(`\n        shard: [${numbers}]\n`), `${suite} ${level}: its shards`)
        const directory = `TEST_COVERAGE_DIR: \${{ contains(fromJSON(inputs.coverage-kinds), '${level}') && format('{0}/coverage/${suite}/${level}/shard-{1}', github.workspace, matrix.shard) || '' }}\n`
        const steps = stepsOf(job).filter((step) => step.includes(directory))
        assert.equal(steps.length, 1, `${suite} ${level}`)
        assert.ok(steps[0].includes(`TEST_SHARD: \${{ matrix.shard }}/${runs.length}\n`))
        assert.ok(steps[0].includes(`pnpm --filter ${SUITES[suite].package} ${runs[0].script}"`))
        measuredInWorkflows[file] += 1
        continue
      }
      for (const run of runs.filter((candidate) => candidate.script)) {
        const call = `pnpm --filter ${SUITES[suite].package} ${run.script}`
        const part = `coverage/${suite}/${level}/${run.part}`
        // Named beside the call on one line, or in the env of a step that makes only that call.
        // Either way the name is empty, and the run unmeasured, when the level's kind is off.
        const inline = new RegExp(
          `TEST_COVERAGE_DIR=${escaped(`\${UNIT_COVERAGE:+$UNIT_COVERAGE/${suite}/${level}/${run.part}}`)} ${escaped(call)}"`,
        )
        const steps = stepsOf(job).filter(
          (step) =>
            (level === 'unit' &&
              inline.test(step) &&
              step.includes(`UNIT_COVERAGE: ${whenOn('unit', 'coverage')}\n`)) ||
            (`${step}\n`.includes(`TEST_COVERAGE_DIR: ${whenOn(level, part)}\n`) &&
              step.split('pnpm --filter').length === 2 &&
              new RegExp(`${escaped(call)}(?:"|\\n)`).test(step)),
        )
        assert.equal(steps.length, 1, `${suite} ${level}: ${call}`)
        measuredInWorkflows[file] += 1
      }
    }
  }
  // The tiers' shards share one step, which the functional job takes from the integration job.
  const shardSteps = stepsOf(jobOf(workflow('intake-tests.yml'), 'integration')).filter((step) =>
    step.includes(SHARD_DIRECTORY),
  )
  assert.equal(shardSteps.length, 1)
  assert.match(shardSteps[0], /pnpm --filter @invimport\/intake-server run "\$TIER_SCRIPT"\n/)
  assert.match(
    jobOf(workflow('intake-tests.yml'), 'functional'),
    /\n {4}steps: \*intake-shard-steps\n/,
  )
  measuredInWorkflows['intake-tests.yml'] += 1
  // No run measures that the table does not list, in these or any other workflow.
  for (const [file, expected] of Object.entries(measuredInWorkflows)) {
    assert.equal(workflow(file).split('TEST_COVERAGE_DIR').length - 1, expected, file)
  }
  for (const file of ['ci.yml', 'lint.yml', 'tier-baseline.yml']) {
    assert.doesNotMatch(workflow(file), /TEST_COVERAGE_DIR/, file)
  }
  for (const gone of ['coverage.yml', 'coverage-main.yml']) {
    assert.equal(existsSync(join(WORKFLOWS, gone)), false, gone)
  }

  // Each frontend test job is handed the directory and names each project's part itself.
  const frontendRunner =
    /env:\n {10}COVERAGE_KINDS: \$\{\{ inputs\.coverage-kinds \}\}\n {8}run: node tooling\/test-budgets\/vitest-projects\.cjs "\$RUNNER_TEMP\/test-reports" "\$RUNNER_TEMP\/test-reports\/vitest-projects\.json" coverage "\$COVERAGE_KINDS"/
  assert.match(
    jobOf(workflow('test.yml'), 'frontend-other'),
    new RegExp(`${frontendRunner.source} --except component 2>&1 \\| tee `),
  )
  assert.match(
    jobOf(workflow('test.yml'), 'frontend-component'),
    new RegExp(
      `${frontendRunner.source.replace('\\n {8}run:', '\\n {10}SHARD: \\$\\{\\{ matrix\\.shard \\}\\}\\/2\\n {8}run:')} --only component --shard "\\$SHARD" 2>&1 \\| tee `,
    ),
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
    /if: >-\n {6}\$\{\{ !cancelled\(\) && needs\.changes\.outputs\.draft != 'true'\n/,
  )
  // Only the written-lines steps ask which event it is: a push to main has no diff to judge.
  const [selection, steps] = coverage.split('\n    steps:\n')
  assert.equal(steps.split('github.event_name').length - 1, 3)
  assert.ok(
    selection.includes("&& (github.event_name == 'pull_request' || github.event_name == 'push')\n"),
  )
  assert.match(
    coverage,
    /uses: actions\/download-artifact@v7\n {8}id: download\n {8}continue-on-error: true\n {8}with:\n {10}pattern: coverage-part-\*\n {10}path: coverage\n {10}merge-multiple: true\n/,
  )
  // The install is for the written-lines checker, which parses source.
  assert.doesNotMatch(coverage, /vitest|--test\b|pnpm (?!install --frozen-lockfile\n)/)
  assert.equal(ci.split('uses: coverallsapp/github-action@').length - 1, 13)

  for (const [name, { file, id, called, output }] of Object.entries(MEASURING_JOBS)) {
    const variable = name.toUpperCase().replace('-', '_')
    assert.ok(coverage.includes(`--job "${name}=$${variable}"`), name)
    // The job runs exactly when its group is selected and the pull request is not a draft, so
    // the collector may take a selected group's missing result for a fault. The frontend result
    // is the rollup of the two jobs that measure; those children use the same selection.
    const { group } = JOBS[name]
    if (name === 'frontend') {
      assert.match(
        jobOf(workflow(file), id),
        /\n {4}if: \$\{\{ always\(\) && inputs\.frontend && !inputs\.draft \}\}\n/,
        `${name}: when it runs`,
      )
      for (const child of ['frontend-other', 'frontend-component']) {
        assert.match(
          jobOf(workflow(file), child),
          /\n {4}if: \$\{\{ inputs\.frontend && !inputs\.draft \}\}\n/,
          `${child}: when it runs`,
        )
      }
    } else {
      assert.match(
        jobOf(workflow(file), id),
        new RegExp(
          `\\n {4}if: \\$\\{\\{ inputs\\.${group} && !inputs\\.draft(?: && !inputs\\.baseline)? \\}\\}\\n`,
        ),
        `${name}: when it runs`,
      )
    }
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
    // replaces them. A failed upload does not fail the test job. A shard names its artifact for
    // its own part, and keeps one only when it measured.
    const tier = Object.hasOwn(MEASURING_JOBS[name], 'group')
    const uploads =
      name === 'frontend'
        ? [
            ['frontend-other', 'frontend'],
            ['frontend-component', 'frontend-component-${{ matrix.shard }}'],
          ]
        : [
            [
              tier ? 'integration' : id,
              tier
                ? 'intake-${{ matrix.tier.level }}-${{ matrix.tier.part }}'
                : name === 'intake-unit'
                  ? 'intake-unit-shard-${{ matrix.shard }}'
                  : name,
            ],
          ]
    for (const [jobId, artifact] of uploads) {
      assert.match(
        jobOf(text, jobId),
        new RegExp(
          `${tier ? escaped("if: ${{ !cancelled() && hashFiles('coverage/**') != '' }}\n        ") : ''}continue-on-error: true\\n {8}uses: actions/upload-artifact@v6\\n {8}with:\\n {10}name: coverage-part-${escaped(artifact)}\\n {10}path: coverage/\\n {10}if-no-files-found: warn\\n {10}overwrite: true\\n`,
        ),
        `${name}: its artifact`,
      )
    }
  }
  for (const group of GROUPS) {
    const variable = `SELECTED_${group.toUpperCase()}`
    assert.ok(coverage.includes(`--selected "${group}=$${variable}"`), group)
    assert.ok(
      coverage.includes(`${variable}: \${{ needs.changes.outputs.${group} == 'true' }}\n`),
      `${group}: its selection`,
    )
  }
  // One step reads the repository variable, and every caller and the collector get its answer.
  assert.match(
    jobOf(ci, 'changes'),
    /id: kinds\n {8}env:\n {10}TEST_COVERAGE_KINDS: \$\{\{ vars\.TEST_COVERAGE_KINDS \}\}\n {10}DEEP: \$\{\{ steps\.paths\.outputs\.deep \}\}\n {8}run: node tooling\/test-coverage\/kinds\.cjs --github-output "\$GITHUB_OUTPUT"\n/,
  )
  assert.equal(ci.split('vars.').length - 1, 1)
  for (const output of ['coverage-kinds', 'coverage-kinds-unknown']) {
    assert.ok(
      jobOf(ci, 'changes').includes(`      ${output}: \${{ steps.kinds.outputs.${output} }}\n`),
      output,
    )
  }
  for (const [called, file] of [
    ['test', 'test.yml'],
    ['intake-tests', 'intake-tests.yml'],
  ]) {
    assert.ok(
      jobOf(ci, called).includes(
        '      coverage-kinds: ${{ needs.changes.outputs.coverage-kinds }}\n',
      ),
      called,
    )
    // A caller that hands on no list, as the tier baseline does, measures nothing.
    assert.match(
      workflow(file),
      /\n {6}coverage-kinds:\n {8}type: string\n {8}required: false\n {8}default: '\[\]'\n/,
      file,
    )
  }
  assert.doesNotMatch(workflow('tier-baseline.yml'), /coverage-kinds/)
  assert.ok(coverage.includes('KINDS: ${{ needs.changes.outputs.coverage-kinds }}\n'))
  assert.ok(
    coverage.includes('UNKNOWN_KINDS: ${{ needs.changes.outputs.coverage-kinds-unknown }}\n'),
  )
  assert.ok(coverage.includes('--kinds "$KINDS" --unknown-kinds "$UNKNOWN_KINDS"'))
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

test('the variable names the kinds that measure, and no value gives the default', () => {
  for (const unset of [undefined, '', '  ', ' , ']) {
    assert.deepEqual(parseKinds(unset), {
      kinds: ['unit', 'other', 'integration'],
      unknown: [],
      fromVariable: false,
    })
  }
  assert.deepEqual(DEFAULT_KINDS, ['unit', 'other', 'integration'])
  assert.equal(VARIABLE, 'TEST_COVERAGE_KINDS')

  // Commas or spaces, any case, any order; the answer is in table order.
  assert.deepEqual(parseKinds('Functional, UNIT').kinds, ['unit', 'functional'])
  assert.deepEqual(parseKinds('integration\nunit integration').kinds, ['unit', 'integration'])
  assert.deepEqual(parseKinds('unit,other,integration,functional').kinds, KINDS)
  // A variable cannot be empty, so a word switches everything off.
  assert.deepEqual(parseKinds('none'), { kinds: [], unknown: [], fromVariable: true })
  assert.deepEqual(parseKinds('none, unit').kinds, ['unit'])
  // A word that names no kind switches nothing on, and is handed on to be reported.
  assert.deepEqual(parseKinds('unit, untegration, e2e, e2e'), {
    kinds: ['unit'],
    unknown: ['untegration', 'e2e'],
    fromVariable: true,
  })
  assert.deepEqual(parseKinds('untegration').kinds, [])
})

test('a deep run leaves the intake tiers unmeasured, since its Deep jobs measure nothing', () => {
  assert.deepEqual(forDeepRun(parseKinds(undefined)).kinds, ['unit', 'other'])
  assert.deepEqual(forDeepRun(parseKinds('functional, unit, smoke')), {
    kinds: ['unit'],
    unknown: ['smoke'],
    fromVariable: true,
  })
})

test('a kind is a level of the table of runs', () => {
  const levels = new Set(measuredLevels().map(({ level }) => level))
  assert.deepEqual([...levels].sort(), [...KINDS].sort())
  for (const kind of DEFAULT_KINDS) {
    assert.ok(KINDS.includes(kind), kind)
  }
  // `pnpm coverage` leaves out the tiers only CI runs whole.
  const local = measuredLevels(undefined, { ci: false })
  assert.equal(local.length, 10)
  assert.deepEqual([...new Set(local.map(({ level }) => level))], ['unit', 'other'])
  assert.deepEqual(
    measuredLevels(['intake-server']).map(({ level }) => level),
    ['unit', 'other', 'integration', 'functional'],
  )
})

test('the kinds are handed on as JSON lists, and a list that is not one is refused', (t) => {
  assert.equal(
    kindOutputs(parseKinds('unit, smoke')),
    'coverage-kinds=["unit"]\ncoverage-kinds-unknown=["smoke"]\n',
  )
  assert.equal(kindOutputs(parseKinds('none')), 'coverage-kinds=[]\ncoverage-kinds-unknown=[]\n')
  assert.deepEqual(readKindList('["unit","other"]', '--kinds'), ['unit', 'other'])
  assert.deepEqual(readKindList('[]', '--kinds'), [])
  for (const bad of ['', 'unit', 'null', '{}', '["unit", 1]']) {
    assert.throws(() => readKindList(bad, '--kinds'), /--kinds needs a JSON list of words/)
  }

  assert.equal(
    describeKinds(parseKinds(undefined)),
    'Coverage is measured for: unit, other, integration (the default, TEST_COVERAGE_KINDS is not set).',
  )
  assert.equal(
    describeKinds(parseKinds('none, smoke')),
    'Coverage is measured for: none (TEST_COVERAGE_KINDS). Unknown kinds: smoke.',
  )

  // The command reads the variable from its environment and writes what the workflow reads.
  const directory = mkdtempSync(join(tmpdir(), 'coverage-kinds-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, 'output.txt')
  const command = join(ROOT, 'tooling/test-coverage/kinds.cjs')
  const run = (args, value) =>
    spawnSync(process.execPath, [command, ...args], {
      env: { ...process.env, TEST_COVERAGE_KINDS: value },
      encoding: 'utf8',
    })
  const made = run(['--github-output', output], 'integration, unit')
  assert.equal(made.status, 0, made.stderr)
  assert.equal(made.stdout, 'Coverage is measured for: unit, integration (TEST_COVERAGE_KINDS).\n')
  assert.equal(
    readFileSync(output, 'utf8'),
    'coverage-kinds=["unit","integration"]\ncoverage-kinds-unknown=[]\n',
  )
  assert.equal(run(['--nope'], '').status, 2)
  assert.equal(run(['--github-output'], '').status, 2)
})

test('a frontend run measures only with a directory and its level’s kind switched on', () => {
  assert.equal(isMeasured('/c', null, ['unit']), true)
  assert.equal(isMeasured(undefined, null, ['unit']), false)
  assert.equal(isMeasured(undefined, ['unit'], ['unit']), false)
  assert.equal(isMeasured('/c', ['other'], ['unit']), false)
  assert.equal(isMeasured('/c', ['other'], ['component'], '1/2'), false)
  assert.equal(isMeasured('/c', ['unit'], ['component'], '2/2'), true)
  assert.equal(isMeasured('/c', ['other'], ['feature']), true)
  assert.equal(isMeasured('/c', ['unit', 'integration'], ['unit-dom']), true)
  assert.equal(isMeasured('/c', [], ['policy']), false)
  assert.throws(() => isMeasured('/c', ['unit'], ['nope']), /is not one measured run/)
})

test('a level whose kind is switched off is named, has no row and is not uploaded', () => {
  const results = [
    result('contracts', 'unit', 'off', null),
    result('contracts', 'other', 'passed', TOTALS),
    result('intake-server', 'unit', 'off', null, ['shard-1', 'shard-2']),
    result('intake-server', 'functional', 'off', null, [
      'shard-1',
      'shard-2',
      'shard-3',
      'shard-4',
      'serial',
    ]),
  ]
  const summary = renderSummary(results, { contracts: TOTALS }, { kinds: ['other', 'integration'] })

  assert.ok(
    summary.startsWith(
      [
        '### Coverage',
        '',
        'Measured kinds: other, integration (TEST_COVERAGE_KINDS).',
        '',
        'Unit level not measured, so the written-lines rule leaves it out: contracts (its measurement is switched off), intake-server (its measurement is switched off).',
        '',
        '| Suite | Level | Tests | Files | Lines | Functions | Branches |',
      ].join('\n'),
    ),
    summary,
  )
  assert.doesNotMatch(summary, /\| contracts \| unit \|/)
  assert.doesNotMatch(summary, /\| intake-server \|/)
  assert.match(summary, /\| contracts \| other \| passed \| 2 \|/)
  assert.match(
    summary,
    /\nSwitched off: contracts \(unit\), intake-server \(unit\), intake-server \(functional\)\.\n/,
  )
  assert.doesNotMatch(summary, /No report|Not run here|Reports found|No result|no such kind/)
  assert.equal(exitCode(results, { failOnTests: false }), 0)
  assert.equal(
    uploadOutputs(results),
    'contracts-unit=false\ncontracts-other=true\nintake-server-unit=false\nintake-server-functional=false\n',
  )

  // Every kind off, and a caller that was not told the kinds.
  assert.match(renderSummary(results, {}, { kinds: [] }), /\nMeasured kinds: none \(TEST_/)
  assert.doesNotMatch(renderSummary(results, {}), /Measured kinds/)
})

test('a report from a switched-off kind, and a word that names no kind, fail the job', () => {
  // A whole report, and one shard's part of a tier.
  const stray = result('contracts', 'unit', 'off', TOTALS)
  const part = result('intake-server', 'functional', 'off', null, [
    'shard-2',
    'shard-3',
    'shard-4',
    'serial',
  ])
  const summary = renderSummary([stray, part], {})

  assert.match(
    summary,
    /\nReports found for contracts \(unit\), intake-server \(functional: shard-2, shard-3, shard-4, serial\), whose measurement is switched off\.\n/,
  )
  assert.doesNotMatch(summary, /whose job is reported as not run/)
  for (const failOnTests of [false, true]) {
    assert.equal(exitCode([stray], { failOnTests }), 1)
    assert.equal(exitCode([part], { failOnTests }), 1)
  }
  assert.equal(uploadOutputs([stray]), 'contracts-unit=false\n')

  const passed = result('contracts', 'unit', 'passed', TOTALS)
  const named = renderSummary([passed], {}, { kinds: ['unit'], unknownKinds: ['untegration'] })
  assert.match(
    named,
    /\nTEST_COVERAGE_KINDS names no such kind: untegration\. The kinds are unit, other, integration, functional\.\n/,
  )
  assert.equal(exitCode([passed], { failOnTests: false, unknownKinds: ['untegration'] }), 1)
  assert.equal(exitCode([passed], { failOnTests: false, unknownKinds: [] }), 0)
})

test('the collector takes a switched-off kind’s level as off whatever its job’s result', (t) => {
  const outcomes = Object.fromEntries(Object.keys(JOBS).map((job) => [job, 'passed']))
  outcomes['intake-functional'] = 'failed'
  const given = { outcomes, kinds: ['unit', 'integration'] }
  assert.equal(collector.levelOutcome(given, 'intake-server', 'unit'), 'passed')
  assert.equal(collector.levelOutcome(given, 'intake-server', 'other'), 'off')
  assert.equal(collector.levelOutcome(given, 'intake-server', 'integration'), 'passed')
  assert.equal(collector.levelOutcome(given, 'intake-server', 'functional'), 'off')
  assert.equal(collector.levelOutcome(given, 'frontend', 'other'), 'off')
  // Told no kinds, every level takes its job's outcome.
  const untold = { outcomes, kinds: null }
  assert.equal(collector.levelOutcome(untold, 'intake-server', 'functional'), 'failed')
  assert.equal(collector.levelOutcome({ outcomes, kinds: [] }, 'contracts', 'unit'), 'off')

  const directory = coverageDirectory(t, {
    'intake-server/unit/shard-1': UNIT_LEVEL,
    'intake-server/unit/shard-2': UNIT_LEVEL,
    'intake-server/integration/shard-1': UNIT_LEVEL,
    'intake-server/integration/shard-2': OTHER_LEVEL,
    'intake-server/integration/shard-3': UNIT_LEVEL,
    'intake-server/integration/shard-4': UNIT_LEVEL,
  })
  const kinds = ['unit', 'integration']
  const outcomeOf = (_suite, level) => (kinds.includes(level) ? 'passed' : 'off')
  const { results, suiteTotals } = collect(directory, ['intake-server'], outcomeOf)

  assert.deepEqual(
    results.map(({ level, outcome, totals, found }) => [level, outcome, totals !== null, found]),
    [
      ['unit', 'passed', true, 2],
      ['other', 'off', false, 0],
      ['integration', 'passed', true, 4],
      ['functional', 'off', false, 0],
    ],
  )
  // A tier's shards merge into one report for its level, and the suite's totals count it.
  const merged = readFileSync(join(directory, 'intake-server/integration/lcov.info'), 'utf8')
  assert.equal(merged, mergedReport([UNIT_LEVEL, OTHER_LEVEL, UNIT_LEVEL, UNIT_LEVEL]))
  const unit = mergedReport([UNIT_LEVEL, UNIT_LEVEL])
  assert.deepEqual(suiteTotals['intake-server'], mergedTotals([unit, merged]))
  assert.equal(exitCode(results, { failOnTests: false }), 0)
  assert.equal(
    uploadOutputs(results),
    'intake-server-unit=true\nintake-server-other=false\nintake-server-integration=true\nintake-server-functional=false\n',
  )

  // `pnpm coverage` runs neither tier, so it collects neither.
  const local = collect(directory, ['intake-server'], () => 'passed', { ci: false })
  assert.deepEqual(
    local.results.map(({ level }) => level),
    ['unit', 'other'],
  )
})
