import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { scriptRunnerArguments } = require('../test-placement/check.cjs')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// One test file of each shape a script could select or miss: directly in a tier, deeper under an
// area, a deep contracts test, and a file that is not a test.
const TIER_FILES = [
  'tests/unit/local/direct.test.ts',
  'tests/unit/local/area/deeper/nested.test.ts',
  'tests/policy/local/area/audit.test.ts',
  'tests/integration/local/area/seam.test.ts',
  'tests/contract/local/schema.test.ts',
  'tests/contract/local/equivalence.deep.test.ts',
  'tests/integration/pg/area/repository.test.ts',
  'tests/functional/pg/routes.test.ts',
  'tests/system/process/area/workers.test.ts',
  'tests/system/serial/area/checkout.test.ts',
]
const NOT_TESTS = ['tests/unit/local/helper.ts', 'tests/support/global-setup.ts']

const namedFiles = ['src/a', 'tests/b'].flatMap((root) =>
  ['x', 'x.policy', 'x.integration', 'x.functional', 'x.functional.serial'].map(
    (name) => root + '/' + name + '.test.ts',
  ),
)
const namedExpected = {
  test: ['x', 'x.policy'],
  'test:unit': ['x', 'x.policy'],
  'test:policy': ['x.policy'],
  'test:pg': ['x.integration'],
  'test:process:parallel': ['x.functional'],
  'test:process:serial': ['x.functional.serial'],
}

function tierFixture(named) {
  const directory = mkdtempSync(join(tmpdir(), 'test-scripts-'))
  for (const path of [...(named ? namedFiles : TIER_FILES), ...NOT_TESTS]) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    const source = path.endsWith('.test.ts')
      ? `import test from 'node:test'\ntest(${JSON.stringify(path)}, () => {})\n`
      : 'export {}\n'
    writeFileSync(join(directory, path), source)
  }
  return directory
}

/** The quoted file globs of a package script, in order. */
function scriptGlobs(script) {
  return [...script.matchAll(/'((?:src|tests)\/[^']+)'/g)].map((match) => match[1])
}

/** The files a package script collects from the fixture tier, run with its own arguments. */
function collected(pkg, name, override) {
  const packageDirectory = join(root, pkg)
  const script =
    override ??
    JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8')).scripts[name]
  const directory = tierFixture(scriptGlobs(script).some((g) => g.startsWith('src/')))
  const tsxLoader = pathToFileURL(join(packageDirectory, 'node_modules/tsx/dist/loader.mjs')).href
  const args = scriptRunnerArguments(script, packageDirectory, [
    '--test-reporter=tap',
    ...scriptGlobs(script),
  ]).map((argument, index, all) =>
    argument === 'tsx' && all[index - 1] === '--import' ? tsxLoader : argument,
  )
  const runner = script.startsWith('node ')
    ? process.execPath
    : join(packageDirectory, 'node_modules/.bin/tsx')
  const env = { ...process.env }
  // A nested node:test run skips its files while it sees the parent's context.
  delete env.NODE_TEST_CONTEXT
  const run = spawnSync(runner, args, { cwd: directory, env, encoding: 'utf8', timeout: 120_000 })
  rmSync(directory, { recursive: true, force: true })
  assert.equal(run.status, 0, `${pkg} ${name}\n${run.stdout}\n${run.stderr}`)
  return [...run.stdout.matchAll(/^ok \d+ - ((?:src|tests)\/\S+)$/gm)]
    .map((match) => match[1])
    .sort()
}

const local = (...names) => TIER_FILES.filter((path) => names.some((name) => path.includes(name)))

function expectedNames(name) {
  return namedFiles
    .filter((file) => namedExpected[name].some((stem) => file.endsWith('/' + stem + '.test.ts')))
    .sort()
}

for (const [name, pattern] of Object.entries({
  test: '!(*.integration|*.functional|*.functional.serial)',
  'test:unit': '!(*.integration|*.functional|*.functional.serial)',
  'test:policy': '*.policy',
  'test:pg': '*.integration',
  'test:process:parallel': '*.functional',
  'test:process:serial': '*.functional.serial',
})) {
  test('intake name patterns for ' + name, () => {
    const script = "node --test 'src/**/" + pattern + ".test.ts' 'tests/**/" + pattern + ".test.ts'"
    assert.deepEqual(collected('intake-server', name, script), expectedNames(name))
  })
}

const EXPECTED = {
  'intake-server': {
    test: local('/local/'),
    'test:unit': local('/unit/', '/policy/'),
    'test:policy': local('/policy/'),
    'test:pg': local('/pg/'),
    'test:process:parallel': local('/process/'),
    'test:process:serial': local('/serial/'),
  },
  contracts: {
    test: local('/local/').filter((path) => !path.endsWith('.deep.test.ts')),
    'test:deep': local('.deep.test.ts'),
    'test:unit': local('/unit/', '/policy/', '/contract/').filter(
      (path) => !path.endsWith('.deep.test.ts'),
    ),
    'test:policy': local('/policy/'),
  },
  'media-decoder': {
    test: local('/local/'),
    'test:unit': local('/unit/', '/policy/'),
    'test:policy': local('/policy/'),
  },
}

for (const [pkg, scripts] of Object.entries(EXPECTED)) {
  for (const [name, expected] of Object.entries(scripts)) {
    test(`${pkg} ${name} collects its tier's tests at any depth and nothing else`, () => {
      const actual = collected(pkg, name)
      const byName = pkg === 'intake-server' && actual.some((file) => file.startsWith('src/'))
      assert.deepEqual(actual, byName ? expectedNames(name) : [...expected].sort())
    })
  }
}

/** Test files of one intake-server tier, found by walking `tests/<kind>/<tier>/`. */
function intakeTier(tier) {
  const tests = join(root, 'intake-server/tests')
  return readdirSync(tests, { withFileTypes: true })
    .filter((kind) => kind.isDirectory())
    .flatMap((kind) => {
      try {
        return readdirSync(join(tests, kind.name, tier), { recursive: true })
          .filter((path) => path.endsWith('.test.ts'))
          .map((path) => relative(join(root, 'intake-server'), join(tests, kind.name, tier, path)))
      } catch {
        return []
      }
    })
    .map((path) => path.split(sep).join('/'))
}

function mediaPgList(suite) {
  const run = spawnSync(process.execPath, ['scripts/run-media-pg.cjs', '--list', suite], {
    cwd: join(root, 'intake-server'),
    encoding: 'utf8',
    timeout: 60_000,
  })
  assert.equal(run.status, 0, run.stderr)
  return run.stdout.trim().split('\n')
}

test('run-media-pg lists every PG file for all-pg', () => {
  const listed = mediaPgList('all-pg')
  assert.ok(listed.length > 0)
  assert.deepEqual([...listed].sort(), intakeTier('pg').sort())
})

test('run-media-pg lists every process file for all-process, serial files last', () => {
  const listed = mediaPgList('all-process')
  const parallel = intakeTier('process').sort()
  const serial = intakeTier('serial').sort()
  assert.ok(parallel.length > 0 && serial.length > 0)
  assert.deepEqual(listed, [...parallel, ...serial])
})

test('every named run-media-pg suite names a file that exists', () => {
  for (const suite of [
    'retention',
    'renditions',
    'backfill',
    'inputs',
    'research',
    'research-processing',
    'executor',
    'startup',
  ]) {
    const [file] = mediaPgList(suite)
    assert.ok(readFileSync(join(root, 'intake-server', file)).length > 0, suite)
  }
})
