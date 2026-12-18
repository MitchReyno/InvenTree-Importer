import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { checkCollection, scriptRuns } = require('../test-placement/node-collection.cjs')
const { PROJECTS } = require('../test-placement/node-projects.cjs')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// One test file of each suffix a script could select or miss, beside source at two depths and in
// an area of `tests`, and files that are not tests.
const SUFFIX_FILES = ['src', 'src/a/deeper', 'tests/b'].flatMap((root) =>
  // The serial suffix is the intake server's alone: no script of another package selects it.
  [
    'x',
    'x.policy',
    'x.contract',
    'x.deep',
    'x.integration',
    'x.functional',
    'x.functional.serial',
  ].map((name) => root + '/' + name + '.test.ts'),
)
const NOT_TESTS = ['src/helper.ts', 'tests/support/global-setup.ts']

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
  for (const path of [...(named ? namedFiles : SUFFIX_FILES), ...NOT_TESTS]) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    const source = path.endsWith('.test.ts')
      ? `import test from 'node:test'\ntest(${JSON.stringify(path)}, () => {})\n`
      : 'export {}\n'
    writeFileSync(join(directory, path), source)
  }
  return directory
}

/** The fixture's files with one of these stems, whatever their directory. */
const suffixed = (...stems) =>
  SUFFIX_FILES.filter((path) => stems.some((stem) => path.endsWith('/' + stem + '.test.ts')))

function expectedNames(name) {
  return namedFiles
    .filter((file) => namedExpected[name].some((stem) => file.endsWith('/' + stem + '.test.ts')))
    .sort()
}

// Every intake script selects through Vitest projects. The serial script also calls the mounted
// one, whose named files the fixture does not hold.
const INTAKE_VITEST_SCRIPTS = [
  'test',
  'test:unit',
  'test:policy',
  'test:pg',
  'test:process:parallel',
  'test:process:serial',
]

// What each script's projects select from the fixture. Every package selects by suffix; the
// intake server has its own suffixes, so its fixture is the named one.
const VITEST_EXPECTED = {
  'intake-server': Object.fromEntries(
    INTAKE_VITEST_SCRIPTS.map((name) => [name, expectedNames(name)]),
  ),
  contracts: {
    test: suffixed('x', 'x.policy', 'x.contract', 'x.integration'),
    'test:deep': suffixed('x.deep'),
    'test:unit': suffixed('x', 'x.contract'),
    'test:other': suffixed('x.policy', 'x.integration'),
    'test:policy': suffixed('x.policy'),
  },
  'media-decoder': {
    test: suffixed('x', 'x.policy', 'x.functional'),
    'test:unit': suffixed('x'),
    'test:other': suffixed('x.policy', 'x.functional'),
    'test:policy': suffixed('x.policy'),
  },
  'test-kit': {
    test: suffixed('x', 'x.integration'),
    'test:unit': suffixed('x'),
    'test:other': suffixed('x.integration'),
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
    'tests/processing/lot-groups-more.functional.test.ts',
    'tests/processing/lot-groups.functional.test.ts',
    'src/processing/processing-media.functional.test.ts',
    'src/processing/processing-suggestions.functional.test.ts',
    'tests/processing/stage-preparation.functional.test.ts',
    'tests/records/record-effects.functional.test.ts',
    'src/review/manual.functional.test.ts',
    'src/agents/raw-output/storage.service.functional.test.ts',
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
