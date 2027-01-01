import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const {
  PACKAGES,
  checkCollection,
  compareWithVitest,
  workflows,
} = require('../test-placement/node-collection.cjs')

const { keptOnNodeTest } = require('../test-placement/node-projects.cjs')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const VITEST_UNIT = 'src/b.test.ts'
const VITEST_INTEGRATION = 'src/a.integration.test.ts'
const KEPT = 'src/owned.test.ts'
const KEPT_RUN = `tsx --test '${KEPT}'`

/** A stand-in checkout holding a `test-kit` package with the given scripts and files. */
function checkout(scripts, files = [VITEST_UNIT, VITEST_INTEGRATION, KEPT], rootScripts = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'node-collection-'))
  mkdirSync(join(directory, 'test-kit'))
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ scripts: rootScripts }))
  writeFileSync(join(directory, 'test-kit/package.json'), JSON.stringify({ scripts }))
  for (const file of files) {
    mkdirSync(dirname(join(directory, 'test-kit', file)), { recursive: true })
    writeFileSync(join(directory, 'test-kit', file), '')
  }
  return directory
}

function problemsOf(scripts, { files, rootScripts, workflows } = {}) {
  const directory = checkout(scripts, files, rootScripts)
  try {
    return checkCollection({
      root: directory,
      packages: [{ name: 'test-kit', complete: ['test'] }],
      workflows,
    }).problems
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('each file run once by its owner passes, and the list names every owner', () => {
  const directory = checkout({ test: `vitest run \${COVERAGE_DIR:+--coverage} && ${KEPT_RUN}` })
  try {
    const { problems, collection } = checkCollection({
      root: directory,
      packages: [{ name: 'test-kit', complete: ['test'] }],
    })
    assert.deepEqual(problems, [])
    assert.deepEqual(collection, [
      { package: 'test-kit', file: VITEST_INTEGRATION, runner: 'vitest', project: 'integration' },
      { package: 'test-kit', file: VITEST_UNIT, runner: 'vitest', project: 'unit' },
      { package: 'test-kit', file: KEPT, runner: 'node:test', project: null },
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a file no complete script runs is named', () => {
  assert.deepEqual(problemsOf({ test: 'vitest run' }), [`test-kit: none of test runs ${KEPT}`])
  assert.deepEqual(
    problemsOf(
      { test: `vitest run && ${KEPT_RUN}` },
      { files: [VITEST_UNIT, KEPT, 'tests/x.policy.test.ts'] },
    ),
    ['test-kit: none of test runs tests/x.policy.test.ts'],
  )
})

test('an aggregate that calls a script twice runs its files twice', () => {
  const problems = problemsOf({
    test: `pnpm run test:vitest && pnpm run test:vitest && ${KEPT_RUN}`,
    'test:vitest': 'vitest run',
  })
  assert.deepEqual(problems.sort(), [
    `test-kit test runs a file more than once: test-kit/${VITEST_INTEGRATION}`,
    `test-kit test runs a file more than once: test-kit/${VITEST_UNIT}`,
    `test-kit: more than one of test runs test-kit/${VITEST_INTEGRATION}`,
    `test-kit: more than one of test runs test-kit/${VITEST_UNIT}`,
  ])
})

test('a file run by the runner that does not own it is named', () => {
  const problems = problemsOf({
    test: `vitest run --project integration && tsx --test 'src/!(*.integration).test.ts'`,
  })
  assert.deepEqual(problems, [
    `test-kit test runs test-kit/${VITEST_UNIT} under node:test; vitest owns it`,
  ])
})

test('every other test script is held to once and to the owner, not to every file', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}`, 'test:unit': 'vitest run --project unit' }
  assert.deepEqual(problemsOf(scripts), [])
  scripts['test:extra'] = 'vitest run --project unit && vitest run --project unit'
  assert.deepEqual(problemsOf(scripts), [
    `test-kit test:extra runs a file more than once: test-kit/${VITEST_UNIT}`,
  ])
})

test('a flag that only lets an empty run pass is read, since it leaves the selection alone', () => {
  const scripts = {
    test: `vitest run && ${KEPT_RUN}`,
    'test:unit': 'vitest run --project unit --passWithNoTests',
  }
  assert.deepEqual(problemsOf(scripts), [])
})

test('an argument that could narrow a run is refused, not read as the whole run', () => {
  const refused = (script, argument) =>
    assert.deepEqual(
      problemsOf({ test: `vitest run && ${KEPT_RUN}`, 'test:unit': script }),
      [`test-kit test:unit has an argument this check cannot read: ${argument}`],
      script,
    )
  refused(`vitest run --project unit ${VITEST_UNIT}`, VITEST_UNIT)
  refused('vitest run --project unit --shard=1/2', '--shard=1/2')
  refused('vitest run --project=unit', '--project=unit')
  refused('vitest run --project gone', '--project gone')
  refused('vitest run ${ONLY:+--testNamePattern=x}', '--testNamePattern=x')
  refused(`tsx --test --test-shard=1/2 '${KEPT}'`, '--test-shard=1/2')
  refused(`tsx --test \${SHARD:+--test-shard=$SHARD} '${KEPT}'`, '--test-shard=$SHARD')
  refused(`tsx --test --test-global-setup=setup.ts '${KEPT}'`, '--test-global-setup=setup.ts')
  refused(
    `tsx --test \${C:+--experimental-test-coverage} '${KEPT}'`,
    '--experimental-test-coverage',
  )
  for (const side of ['include', 'exclude']) {
    const flag = `'--test-coverage-${side}=src/**'`
    refused(`tsx --test \${C:+${flag}} '${KEPT}'`, flag)
  }
  refused('pnpm run test ${ONLY:+--bail}', '--bail')
  refused(`tsx --test --test-name-pattern=one '${KEPT}'`, '--test-name-pattern=one')
  refused(`tsx --test '${KEPT}' scripts/other.ts`, 'scripts/other.ts')
})

test('reporting and coverage set from the environment are read', () => {
  const builtIn =
    'tsx --test --test-timeout=60000 --import ../guard.mjs --test-reporter=spec --test-reporter-destination=stdout ${JUNIT:+--test-reporter=junit --test-reporter-destination=$JUNIT} --test-concurrency=${N:-4}'
  const coverage = '${COVERAGE_DIR:+--coverage --coverage.reportsDirectory=$COVERAGE_DIR/x}'
  assert.deepEqual(problemsOf({ test: `vitest run ${coverage} && ${builtIn} '${KEPT}'` }), [])
})

/** The problems of a stand-in intake server holding these scripts and files. */
function intakeProblems(scripts, files) {
  const directory = mkdtempSync(join(tmpdir(), 'node-collection-intake-'))
  try {
    mkdirSync(join(directory, 'intake-server'))
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ scripts: {} }))
    writeFileSync(join(directory, 'intake-server/package.json'), JSON.stringify({ scripts }))
    for (const file of files) {
      mkdirSync(dirname(join(directory, 'intake-server', file)), { recursive: true })
      writeFileSync(join(directory, 'intake-server', file), '')
    }
    return checkCollection({
      root: directory,
      packages: [{ name: 'intake-server', complete: ['test:functional'] }],
    }).problems
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const [MOUNTED] = keptOnNodeTest('intake-server')
const SERIAL = 'src/a/x.functional.serial.test.ts'
const FUNCTIONAL = 'tests/a/y.functional.test.ts'
const INTAKE_SCRIPTS = {
  'test:functional': 'pnpm run test:functional:parallel && pnpm run test:functional:serial',
  'test:functional:parallel': 'vitest run --project functional --maxWorkers=${N:-2}',
  'test:functional:serial':
    'INTAKE_TEST_NO_SWEEP=1 vitest run --project functional-serial --no-file-parallelism && pnpm run test:functional:mounted',
  'test:functional:mounted': `tsx --test --test-concurrency=2 ${MOUNTED}`,
}

test('the duration shard runner is read as the whole project', () => {
  const files = [SERIAL, FUNCTIONAL, MOUNTED]
  assert.deepEqual(
    intakeProblems(
      {
        ...INTAKE_SCRIPTS,
        'test:functional:parallel': 'node scripts/run-duration-shard.cjs functional',
      },
      files,
    ),
    [],
  )
  assert.match(
    intakeProblems(
      {
        ...INTAKE_SCRIPTS,
        'test:functional:parallel': 'node scripts/run-duration-shard.cjs functional extra',
      },
      files,
    )[0],
    /cannot read: functional extra/,
  )
})

test('a serial script that leaves the sweep out and runs one file at a time is read', () => {
  const files = [SERIAL, FUNCTIONAL, MOUNTED]
  assert.deepEqual(intakeProblems(INTAKE_SCRIPTS, files), [])

  // Any other assignment could change what runs, so the command is not followed.
  for (const assignment of ['INTAKE_TEST_NO_SWEEP=0', 'INTAKE_TEST_SHARD=1/2', 'NO_SWEEP=1']) {
    const scripts = {
      ...INTAKE_SCRIPTS,
      'test:functional:serial': INTAKE_SCRIPTS['test:functional:serial'].replace(
        'INTAKE_TEST_NO_SWEEP=1',
        assignment,
      ),
    }
    const [first] = intakeProblems(scripts, files)
    assert.match(first, /cannot follow/, assignment)
    assert.ok(first.includes(assignment), first)
  }
  // The assignment is read only where it starts the command.
  assert.match(
    intakeProblems(
      {
        ...INTAKE_SCRIPTS,
        'test:functional:parallel': 'vitest run --project functional INTAKE_TEST_NO_SWEEP=1',
      },
      files,
    )[0],
    /argument this check cannot read: INTAKE_TEST_NO_SWEEP=1/,
  )
})

test('a mounted file runs once: by the built-in runner, through the serial script', () => {
  const files = [SERIAL, FUNCTIONAL, MOUNTED]
  // Left out of the mounted script, no runner runs it: no project collects a kept file.
  assert.deepEqual(
    intakeProblems(
      {
        ...INTAKE_SCRIPTS,
        'test:functional:serial':
          'INTAKE_TEST_NO_SWEEP=1 vitest run --project functional-serial --no-file-parallelism',
      },
      files,
    ),
    [`intake-server: none of test:functional runs ${MOUNTED}`],
  )
  // Named in a second script of the tier, it runs twice.
  const twice = intakeProblems(
    {
      ...INTAKE_SCRIPTS,
      'test:functional:parallel': `${INTAKE_SCRIPTS['test:functional:parallel']} && tsx --test ${MOUNTED}`,
    },
    files,
  )
  assert.deepEqual(twice, [
    `intake-server test:functional runs a file more than once: intake-server/${MOUNTED}`,
    `intake-server: more than one of test:functional runs intake-server/${MOUNTED}`,
  ])
  // A converted file named to the built-in runner is run by the runner that does not own it.
  const wrong = intakeProblems(
    {
      ...INTAKE_SCRIPTS,
      'test:functional:mounted': `${INTAKE_SCRIPTS['test:functional:mounted']} ${FUNCTIONAL}`,
    },
    files,
  )
  assert.ok(
    wrong.includes(
      `intake-server test:functional:mounted runs intake-server/${FUNCTIONAL} under node:test; vitest owns it`,
    ),
    wrong.join('\n'),
  )
})

test('a command the check cannot follow, a missing script and a loop are named', () => {
  assert.match(
    problemsOf({ test: `node scripts/run.cjs && vitest run && ${KEPT_RUN}` })[0],
    /cannot follow: node scripts\/run\.cjs/,
  )
  assert.deepEqual(problemsOf({ test: `pnpm run gone && vitest run && ${KEPT_RUN}` }), [
    'test-kit has no script gone',
  ])
  assert.match(problemsOf({ test: 'pnpm run test' })[0], /test-kit test calls itself/)
})

test('every root script is followed into the package scripts it calls', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}`, 'test:unit': 'vitest run --project unit' }
  const call = 'pnpm --filter @invimport/test-kit'
  assert.deepEqual(
    problemsOf(scripts, {
      rootScripts: {
        check: `eslint . && ${call} typecheck && pnpm --filter @invimport/frontend test`,
        'test:all': `pnpm run test:kit && uv run pytest`,
        'test:kit': `${call} test`,
      },
    }),
    [],
  )
  const twice = problemsOf(scripts, {
    rootScripts: { 'test:policy': `${call} test:unit && ${call} run test:unit` },
  })
  assert.deepEqual(twice, [`root test:policy runs a file more than once: test-kit/${VITEST_UNIT}`])
  assert.deepEqual(
    problemsOf(scripts, { rootScripts: { narrowed: `${call} run test --project unit` } }),
    [
      'root narrowed passes test-kit test an argument this check cannot read: --project',
      'root narrowed passes test-kit test an argument this check cannot read: unit',
    ],
  )
  // An argument reaches the package script through an alias, or only when a variable is set.
  assert.deepEqual(
    problemsOf(scripts, {
      rootScripts: { kit: `${call} test`, narrowed: 'pnpm run kit --project unit' },
    }),
    [
      'root narrowed passes kit an argument this check cannot read: --project',
      'root narrowed passes kit an argument this check cannot read: unit',
    ],
  )
  assert.deepEqual(
    problemsOf(scripts, { rootScripts: { narrowed: `${call} test \${ONLY:+--project unit}` } }),
    [
      'root narrowed passes test-kit test an argument this check cannot read: --project',
      'root narrowed passes test-kit test an argument this check cannot read: unit',
    ],
  )
  assert.deepEqual(
    problemsOf(scripts, { rootScripts: { other: 'pnpm run lint --fix', lint: 'eslint .' } }),
    [],
  )
  assert.deepEqual(problemsOf(scripts, { rootScripts: { any: `${call} test:gone` } }), [
    'test-kit has no script test:gone',
  ])
  assert.deepEqual(problemsOf(scripts, { rootScripts: { quick: `tsx --test test-kit/${KEPT}` } }), [
    `root quick starts a runner on a package's files: tsx --test test-kit/${KEPT}`,
  ])
  assert.deepEqual(
    problemsOf(scripts, { rootScripts: { quick: `${call} exec vitest run ${VITEST_UNIT}` } }),
    [`root quick starts a runner in test-kit: ${call} exec vitest run ${VITEST_UNIT}`],
  )
  assert.deepEqual(
    problemsOf(scripts, {
      rootScripts: { quoted: `pnpm --filter '@invimport/test-kit' test:gone` },
    }),
    ['test-kit has no script test:gone'],
  )
})

test('a root aggregate reaches every package', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}` }
  const call = 'pnpm --filter @invimport/test-kit test'
  assert.deepEqual(
    problemsOf(scripts, { rootScripts: { test: 'pnpm run test:intake', 'test:intake': call } }),
    [],
  )
  assert.deepEqual(
    problemsOf(scripts, {
      rootScripts: {
        test: 'pnpm run test:intake',
        'test:intake': 'pnpm run lint',
        lint: 'eslint .',
      },
    }),
    ['root test runs no test of test-kit', 'root test:intake runs no test of test-kit'],
  )
})

test('a workflow may call only test scripts the package has, by name or through its matrix', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}`, 'test:unit': 'vitest run --project unit' }
  const call = 'run: pnpm --filter @invimport/test-kit'
  const workflow = (text) => [{ name: 'ci.yml', text }]
  assert.deepEqual(
    problemsOf(scripts, {
      workflows: workflow(
        `${call} test\n${call} typecheck\n- { script: 'test:unit' }\n${call} run "$TIER_SCRIPT"\n`,
      ),
    }),
    [],
  )
  assert.deepEqual(problemsOf(scripts, { workflows: workflow(`${call} run test:extra\n`) }), [
    'ci.yml calls test-kit test:extra, which the package does not have',
  ])
  assert.deepEqual(
    problemsOf(scripts, {
      workflows: workflow("run: pnpm --filter '@invimport/test-kit' test:extra\n"),
    }),
    ['ci.yml calls test-kit test:extra, which the package does not have'],
  )
  assert.deepEqual(
    problemsOf(scripts, {
      workflows: workflow(`- { script: 'test:gone' }\n${call} run "$TIER_SCRIPT"\n`),
    }),
    ['ci.yml calls test-kit test:gone, which the package does not have'],
  )
  assert.deepEqual(problemsOf(scripts, { workflows: workflow(`${call} run "$TIER_SCRIPT"\n`) }), [
    'ci.yml calls a test-kit script through "$TIER_SCRIPT" with no matrix script',
  ])
  assert.deepEqual(
    problemsOf(scripts, {
      workflows: workflow(`- { script: 'test:gone' }\n${call} run "$script"\n`),
    }),
    ['ci.yml calls test-kit test:gone, which the package does not have'],
  )
})

test('the intake shard workflow call is checked against the package scripts', () => {
  const text = readFileSync(join(root, '.github/workflows/intake-tests.yml'), 'utf8')
  const typo = text.replaceAll(
    "script: 'test:functional:parallel'",
    "script: 'test:functional:paralel'",
  )
  const { problems } = checkCollection({
    workflows: [{ name: 'intake-tests.yml', text: typo }],
  })
  assert.ok(
    problems.includes(
      'intake-tests.yml calls intake-server test:functional:paralel, which the package does not have',
    ),
    problems.join('\n'),
  )
})

test("a workflow call may be followed by the shell's words, not by arguments", () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}` }
  const call = 'pnpm --filter @invimport/test-kit test'
  const problems = (line) => problemsOf(scripts, { workflows: [{ name: 'ci.yml', text: line }] })
  for (const line of [
    `run: ${call}\n`,
    `run: ${call} 2>&1 | tee -a "$LOG"\n`,
    `run: node time-runs.cjs "$OUT" "test-kit test=${call}"\n`,
    `run: ${call} && echo done\n`,
  ]) {
    assert.deepEqual(problems(line), [], line)
  }
  assert.deepEqual(problems(`run: ${call} --project unit\n`), [
    'ci.yml passes test-kit test an argument this check cannot read: --project unit',
  ])
  assert.deepEqual(problems(`run: ${call} -- src/b.test.ts\n`), [
    'ci.yml passes test-kit test an argument this check cannot read: -- src/b.test.ts',
  ])
  // A quoted word after the call is an argument unless the call sits inside that quote.
  for (const filter of ['"owned.test.ts"', "'owned.test.ts' 2>&1"]) {
    assert.deepEqual(problems(`run: ${call} ${filter}\n`), [
      `ci.yml passes test-kit test an argument this check cannot read: ${filter}`,
    ])
  }
  assert.deepEqual(problems(`run: echo "$OUT" && ${call} "owned.test.ts"\n`), [
    'ci.yml passes test-kit test an argument this check cannot read: "owned.test.ts"',
  ])
})

test('a workflow may give one Vitest run a case deadline or its matrix’s shard, and nothing else', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}`, 'test:unit': 'vitest run --project unit' }
  const unit = 'pnpm --filter @invimport/test-kit test:unit'
  const problems = (line) => problemsOf(scripts, { workflows: [{ name: 'test.yml', text: line }] })
  assert.deepEqual(problems(`run: ${unit} --testTimeout=300000 2>&1 | tee -a "$LOG"\n`), [])
  assert.deepEqual(problems(`run: ${unit} --testTimeout=300000\n`), [])
  assert.deepEqual(problems(`run: ${unit} --testTimeout=300000 --project policy\n`), [
    'test.yml passes test-kit test:unit an argument this check cannot read: --testTimeout=300000 --project policy',
  ])
  for (const unread of ['--testTimeout 300000', '--testTimeout=none', '--testTimeout=5 -t name']) {
    assert.deepEqual(problems(`run: ${unit} ${unread}\n`), [
      `test.yml passes test-kit test:unit an argument this check cannot read: ${unread}`,
    ])
  }
  assert.deepEqual(problems(`run: ${unit} --testTimeout=300000 "cleanup.test.ts" 2>&1\n`), [
    'test.yml passes test-kit test:unit an argument this check cannot read: --testTimeout=300000 "cleanup.test.ts" 2>&1',
  ])
  assert.deepEqual(problems(`run: time "a=${unit} --shard=$SHARD" 2>&1\n`), [])
  assert.deepEqual(problems(`run: ${unit} --shard=1/2\n`), [
    'test.yml passes test-kit test:unit an argument this check cannot read: --shard=1/2',
  ])
  // pnpm would hand the deadline to the kept file's run, which is not Vitest.
  assert.deepEqual(problems('run: pnpm --filter @invimport/test-kit test --testTimeout=300000\n'), [
    'test.yml passes test-kit test an argument this check cannot read: --testTimeout=300000',
  ])
})

test('a workflow that shards a script runs every shard', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}` }
  const entry = (shard) => `- { label: 'x', script: 'test', shard: '${shard}', group: 'g' }\n`
  const workflow = (shards) => [{ name: 'ci.yml', text: shards.map(entry).join('') }]
  assert.deepEqual(problemsOf(scripts, { workflows: workflow(['1/3', '2/3', '3/3', '']) }), [])
  assert.deepEqual(problemsOf(scripts, { workflows: workflow(['1/3', '3/3']) }), [
    'ci.yml runs test in shards 1/3, 3/3, not every shard of 3',
  ])
  assert.deepEqual(problemsOf(scripts, { workflows: workflow(['1/2', '2/2', '2/2']) }), [
    'ci.yml runs test in shards 1/2, 2/2, 2/2, not every shard of 2',
  ])
})

test('Vitest must collect what the list gives it, once', () => {
  const collection = [
    { package: 'test-kit', file: 'a.test.ts', runner: 'vitest', project: 'unit' },
    { package: 'test-kit', file: 'kept.test.ts', runner: 'node:test', project: null },
  ]
  assert.deepEqual(
    compareWithVitest('test-kit', collection, [{ file: 'a.test.ts', project: 'unit' }]),
    [],
  )
  assert.deepEqual(
    compareWithVitest('test-kit', collection, [
      { file: 'a.test.ts', project: 'integration' },
      { file: 'a.test.ts', project: 'unit' },
      { file: 'kept.test.ts', project: 'unit' },
    ]),
    [
      'test-kit: Vitest collects integration a.test.ts, which the list does not give it',
      'test-kit: Vitest collects unit kept.test.ts, which the list does not give it',
      'test-kit: more than one Vitest project collects test-kit/a.test.ts',
    ],
  )
  assert.deepEqual(compareWithVitest('test-kit', collection, []), [
    'test-kit: Vitest does not collect unit a.test.ts',
  ])
})

test('the repository passes with its own root scripts and workflows', () => {
  const { problems, collection } = checkCollection({ workflows: workflows(root) })
  assert.deepEqual(problems, [])
  for (const { name } of PACKAGES) {
    assert.ok(
      collection.some((entry) => entry.package === name),
      name,
    )
  }
})

test('--list writes the list of every file with its owner, which a shard keeps for its rollup', () => {
  const directory = mkdtempSync(join(tmpdir(), 'node-collection-list-'))
  try {
    const list = join(directory, 'collection.json')
    const output = execFileSync(
      process.execPath,
      [join(root, 'tooling/test-placement/node-collection.cjs'), '--list', list],
      { encoding: 'utf8' },
    )
    assert.equal(output, '')
    const collection = JSON.parse(readFileSync(list, 'utf8'))
    assert.deepEqual(collection, checkCollection().collection)
    const integration = collection.filter(
      (entry) => entry.package === 'intake-server' && entry.project === 'integration',
    )
    assert.ok(integration.length > 100)
    assert.ok(integration.every((entry) => entry.file.endsWith('.integration.test.ts')))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
