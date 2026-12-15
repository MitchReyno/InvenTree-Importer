import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { scriptRunnerArguments } = require('../test-placement/check.cjs')
const { checkCollection, scriptRuns } = require('../test-placement/node-collection.cjs')
const { PROJECTS } = require('../test-placement/node-projects.cjs')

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
  'test:unit': ['x'],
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

// The built-in runner's globs. The unit and policy scripts select through Vitest projects, below.
const INTAKE_VITEST_SCRIPTS = ['test', 'test:unit', 'test:policy']

for (const [name, pattern] of Object.entries({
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
  'intake-server': Object.fromEntries(
    Object.keys(namedExpected)
      .filter((name) => !INTAKE_VITEST_SCRIPTS.includes(name))
      .map((name) => [name, expectedNames(name)]),
  ),
}

// Vitest packages: what each script's projects select from the same fixture tier. Intake's
// projects select by suffix, so its fixture is the named one.
const VITEST_EXPECTED = {
  'intake-server': Object.fromEntries(
    INTAKE_VITEST_SCRIPTS.map((name) => [name, expectedNames(name)]),
  ),
  contracts: {
    test: local('/local/').filter((path) => !path.endsWith('.deep.test.ts')),
    'test:deep': local('.deep.test.ts'),
    'test:unit': local('/unit/', '/policy/', '/contract/').filter(
      (path) => !path.endsWith('.deep.test.ts'),
    ),
    'test:policy': local('/policy/'),
  },
  'media-decoder': {
    test: local('/unit/local/', '/policy/local/'),
    'test:unit': local('/unit/local/', '/policy/local/'),
    'test:policy': local('/policy/local/'),
  },
  'test-kit': {
    test: local('/unit/local/', '/integration/local/'),
    'test:unit': local('/unit/local/'),
  },
}

for (const [pkg, scripts] of Object.entries(VITEST_EXPECTED)) {
  for (const [name, expected] of Object.entries(scripts)) {
    test(`${pkg} ${name} collects its projects' tests at any depth and nothing else`, () => {
      const directory = tierFixture(pkg === 'intake-server')
      const manifest = JSON.parse(readFileSync(join(root, pkg, 'package.json'), 'utf8'))
      const packages = new Map([
        [
          pkg,
          { name: pkg, directory, scripts: manifest.scripts, kept: [], projects: PROJECTS[pkg] },
        ],
      ])
      const { runs, unknown } = scriptRuns({ packages }, pkg, name)
      rmSync(directory, { recursive: true, force: true })
      assert.deepEqual(unknown, [])
      assert.deepEqual(runs.map(({ file }) => file).sort(), [...expected].sort())
    })
  }
}

test('the collection check follows every package script the fixtures name', () => {
  assert.deepEqual(checkCollection().problems, [])
})

for (const [pkg, scripts] of Object.entries(EXPECTED)) {
  for (const [name, expected] of Object.entries(scripts)) {
    test(`${pkg} ${name} collects its tier's tests at any depth and nothing else`, () => {
      const actual = collected(pkg, name)
      assert.deepEqual(actual, [...expected].sort())
    })
  }
}

function intakeTier(tier) {
  const formerPg = new Set([
    'tests/agents/agent-effort.functional.test.ts',
    'src/agents/tools/image-tools.service.functional.test.ts',
    'src/agents/model-catalog/model-catalog.functional.test.ts',
    'tests/capture/capture-process.functional.test.ts',
    'src/dev/dev-effects-migration.functional.test.ts',
    'tests/execution/designation.functional.test.ts',
    'tests/execution/effects-cutover.functional.test.ts',
    'src/execution/executor.functional.test.ts',
    'tests/execution/supported-effects.functional.test.ts',
    'src/inbox/inbox.functional.test.ts',
    'src/inventory/inventory-credential-process.functional.test.ts',
    'src/live/live-bounds-process.functional.test.ts',
    'tests/media/batch-settings-journey.functional.test.ts',
    'src/media/media-admission.functional.test.ts',
    'tests/media/media-executor.functional.test.ts',
    'src/media/media-renditions.functional.test.ts',
    'tests/media/media-startup-authority.functional.test.ts',
    'src/media/media.functional.test.ts',
    'src/operations/effects-activation.functional.test.ts',
    'src/operations/operations.functional.test.ts',
    'tests/processing/lot-groups.functional.test.ts',
    'src/processing/processing-media.functional.test.ts',
    'src/processing/processing-suggestions.functional.test.ts',
    'tests/processing/stage-preparation.functional.test.ts',
    'tests/records/record-effects.functional.test.ts',
    'src/review/manual.functional.test.ts',
    'src/agents/raw-output-storage.service.functional.test.ts',
    'tests/media/host-decoder.functional.test.ts',
    'src/media/media-backfill.functional.test.ts',
    'src/media/media-busy-decoder.functional.test.ts',
    'src/media/media-image-selection.functional.test.ts',
  ])
  const files = ['src', 'tests'].flatMap((dir) =>
    readdirSync(join(root, 'intake-server', dir), { recursive: true }).map(
      (file) => dir + '/' + file.split(sep).join('/'),
    ),
  )
  if (tier === 'pg') {
    return files.filter((file) => file.endsWith('.integration.test.ts') || formerPg.has(file))
  }
  return files.filter(
    (file) =>
      !formerPg.has(file) &&
      file.endsWith(tier === 'serial' ? '.functional.serial.test.ts' : '.functional.test.ts'),
  )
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

test('intake type commands preserve the database runners and functional ordering', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
  const intake = JSON.parse(readFileSync(join(root, 'intake-server/package.json'), 'utf8')).scripts
  for (const kind of ['unit', 'policy', 'integration', 'functional']) {
    assert.equal(
      scripts['test:intake:' + kind],
      'pnpm --filter @invimport/intake-server test:' + kind,
    )
  }
  assert.equal(intake['test:integration'], 'pnpm run test:pg')
  assert.equal(intake['test:functional'], 'pnpm run test:process')
  assert.equal(
    intake['test:process'],
    'pnpm run test:process:parallel && pnpm run test:process:serial',
  )
})
