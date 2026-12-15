import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
} = require('../test-placement/node-collection.cjs')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const VITEST_UNIT = 'tests/unit/local/a.test.ts'
const VITEST_INTEGRATION = 'tests/integration/local/b.test.ts'
const KEPT = 'tests/unit/local/owned.test.ts'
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

function problemsOf(scripts, { files, rootScripts, workflowText, partial = [] } = {}) {
  const directory = checkout(scripts, files, rootScripts)
  try {
    return checkCollection({
      root: directory,
      packages: [{ name: 'test-kit', complete: ['test'], partial }],
      workflowText,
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
      packages: [{ name: 'test-kit', complete: ['test'], partial: [] }],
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
      { files: [VITEST_UNIT, KEPT, 'tests/x.test.ts'] },
    ),
    ['test-kit: none of test runs tests/x.test.ts'],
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
    test: `vitest run --project integration && tsx --test 'tests/unit/local/**/*.test.ts'`,
  })
  assert.deepEqual(problems, [
    `test-kit test runs test-kit/${VITEST_UNIT} under node:test; vitest owns it`,
  ])
})

test('a partial script is held to once and to the owner, not to every file', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}`, 'test:unit': 'vitest run --project unit' }
  assert.deepEqual(problemsOf(scripts, { partial: ['test:unit'] }), [])
  scripts['test:unit'] = 'vitest run --project unit && vitest run --project unit'
  assert.deepEqual(problemsOf(scripts, { partial: ['test:unit'] }), [
    `test-kit test:unit runs a file more than once: test-kit/${VITEST_UNIT}`,
  ])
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

test('a root script that reaches a file twice is named', () => {
  const problems = problemsOf(
    { test: `vitest run && ${KEPT_RUN}` },
    {
      rootScripts: {
        'test:intake':
          'pnpm --filter @invimport/test-kit test && pnpm --filter @invimport/test-kit test',
      },
    },
  )
  assert.equal(problems.length, 3)
  assert.match(problems[0], /^root test:intake runs a file more than once: test-kit\//)
})

test('a workflow may call only scripts the check follows', () => {
  const scripts = { test: `vitest run && ${KEPT_RUN}`, 'test:extra': 'vitest run' }
  const workflowText =
    'run: pnpm --filter @invimport/test-kit test\nrun: pnpm --filter @invimport/test-kit test:extra\n'
  assert.deepEqual(problemsOf(scripts, { workflowText }), [
    'a workflow calls test-kit test:extra, which this check does not follow',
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

test('the repository passes, and every script a workflow calls is followed', () => {
  const directory = join(root, '.github/workflows')
  const workflowText = readdirSync(directory)
    .map((name) => readFileSync(join(directory, name), 'utf8'))
    .join('\n')
  const { problems, collection } = checkCollection({ workflowText })
  assert.deepEqual(problems, [])
  for (const { name } of PACKAGES) {
    assert.ok(
      collection.some((entry) => entry.package === name),
      name,
    )
  }
})
