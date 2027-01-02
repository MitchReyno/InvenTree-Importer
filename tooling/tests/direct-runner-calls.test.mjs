import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

// Named test files of the Node packages are run through intake-server/scripts/run-test-files.cjs,
// which knows each file's runner. Anything else that starts a runner on them fails here.

const root = resolve(import.meta.dirname, '../..')
const PACKAGES = ['intake-server', 'contracts', 'media-decoder', 'test-kit']
const SCRIPT_ROOTS = [
  'tooling/',
  '.github/',
  'intake-server/scripts/',
  'intake-server/tests/qualification/',
]

/** Files that may name a runner, each with the reason. */
const EXEMPT = {
  'intake-server/scripts/run-test-files.cjs': 'the launcher',
  'intake-server/scripts/run-duration-shard.cjs':
    'runs one duration shard of a project the collection check already follows',
  'tooling/deployment/tests/dispatch/smoke.sh': 'runs inside an app image, which has no launcher',
  'tooling/deployment/tests/dispatch/live-tools.sh': 'runs against a paired VM, as smoke.sh does',
  'tooling/test-budgets/vitest-projects.cjs': 'lists the frontend projects only',
  'tooling/test-coverage/run.cjs':
    'runs a package script or a whole project from the table of measured runs, never a named file; coverage.test.cjs holds the table to the projects',
  'tooling/test-placement/vitest-collection.cjs': 'collects the frontend projects only',
  'tooling/test-placement/deep-unit.cjs':
    'repeats files a Vitest run has just reported, so each one has that runner',
  'tooling/test-placement/node-collection.cjs': 'reads the package scripts to check them',
  '.github/scripts/test_ci_paths.py': 'a unit test that quotes a package script as data',
  '.github/scripts/test_shard_rollups.py': 'a unit test that quotes a package script as data',
  '.github/scripts/test_tier_baseline.py': 'a unit test that quotes a package script as data',
}

const COMMAND_LINES = [
  /\btsx\b[^\n|;&]*\s--test(?![\w-])/,
  /\bnode\b[^\n|;&]*\s--test(?![\w-])/,
  /\bvitest\s+run\b/,
]
/** An array literal that names a runner flag or the Vitest binary as one of its arguments. */
const ARGUMENT_LIST = /\[[^[\]]*['"`](?:--test|vitest)['"`][^[\]]*\]/

/** The source with the calls outside this rule removed: tooling's own tests, the frontend, e2e. */
function inScope(source) {
  return source
    .split('\n')
    .filter((line) => !/tooling\/tests\/|@invimport\/(?:frontend|e2e)\b/.test(line))
    .join('\n')
}

function callsRunner(source) {
  const code = inScope(source)
  return COMMAND_LINES.some((pattern) => pattern.test(code)) || ARGUMENT_LIST.test(code)
}

/** A package script other than its `test` scripts, which the collection check follows instead. */
function checkedScripts(manifest) {
  return Object.entries(JSON.parse(manifest).scripts ?? {}).filter(
    ([name]) => !/^test(?::|$)/.test(name),
  )
}

/** Every direct runner call among the given files, as `file` or `file: script`. */
function directCalls(files, read) {
  const found = []
  for (const file of files) {
    const manifest = PACKAGES.find((name) => file === `${name}/package.json`)
    if (manifest) {
      for (const [name, command] of checkedScripts(read(file))) {
        if (callsRunner(command)) {
          found.push(`${file}: ${name}`)
        }
      }
      continue
    }
    const scoped =
      /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file) ||
      (SCRIPT_ROOTS.some((directory) => file.startsWith(directory)) &&
        /\.(?:[cm]?js|ts|sh|py|ya?ml)$/.test(file))
    const exempt = file in EXEMPT || file.startsWith('tooling/tests/')
    if (scoped && !exempt && callsRunner(read(file))) {
      found.push(file)
    }
  }
  return found.sort()
}

function repositoryFiles() {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .trim()
    .split('\n')
    .filter((file) => existsSync(join(root, file)))
}

test('nothing outside the launcher starts a runner on the Node packages', () => {
  const found = directCalls(repositoryFiles(), (file) => readFileSync(join(root, file), 'utf8'))
  assert.deepEqual(
    found,
    [],
    'run named test files through intake-server/scripts/run-test-files.cjs',
  )
})

test('every exemption names a file that exists', () => {
  for (const file of Object.keys(EXEMPT)) {
    assert.ok(existsSync(join(root, file)), file)
  }
})

const fixtures = {
  'intake-server/scripts/new-check.cjs': `spawnSync('pnpm', [\n  'exec',\n  'tsx',\n  '--test',\n  file,\n])`,
  'tooling/checks/vitest-call.cjs': "spawn(process.execPath, [cli, 'vitest', 'run', file])",
  'intake-server/tests/qualification/probe.ts': 'spawn("pnpm", ["exec", "tsx", "--test", file])',
  'tooling/checks/run.sh': 'cd intake-server && node --import tsx --test tests/a/x.test.ts',
  '.github/scripts/run.sh': 'npx tsx --test "$FILE"',
  '.github/workflows/new.yml': '        run: node --test contracts/tests/unit/local/x.test.ts',
  '.github/workflows/vitest.yml': '        run: pnpm exec vitest run --project unit src/a.test.ts',
}

test('a new script, workflow or package script that calls a runner directly is refused', () => {
  for (const [file, source] of Object.entries(fixtures)) {
    assert.deepEqual(
      directCalls([file], () => source),
      [file],
      file,
    )
  }
  const manifest = JSON.stringify({
    scripts: {
      test: "tsx --test 'tests/**/*.test.ts'",
      'test:unit': 'vitest run --project unit',
      qualify: 'tsx --test tests/qualification/x.test.ts',
      typecheck: 'tsc -p tsconfig.json',
    },
  })
  for (const name of PACKAGES) {
    const file = `${name}/package.json`
    assert.deepEqual(
      directCalls([file], () => manifest),
      [`${file}: qualify`],
    )
  }
})

test('the launcher, the exemptions and calls outside the rule pass', () => {
  const direct = fixtures['intake-server/scripts/new-check.cjs']
  const allowed = {
    'intake-server/scripts/run-test-files.cjs': direct,
    'tooling/deployment/tests/dispatch/smoke.sh': fixtures['tooling/checks/run.sh'],
    'tooling/tests/run.cjs': "spawn(process.execPath, ['--test', file])",
    'tooling/checks/launch.cjs':
      "spawnSync(process.execPath, ['scripts/run-test-files.cjs', file])",
    'tooling/checks/flags.cjs': "const runsTests = args.includes('--test') || name === 'vitest'",
    '.github/workflows/tooling.yml': '        run: node --test tooling/tests/formatting.test.mjs',
    '.github/workflows/frontend.yml':
      '        run: pnpm --filter @invimport/frontend exec vitest run',
    '.github/workflows/kinds.yml': '        run: pnpm --filter @invimport/intake-server test:unit',
    'intake-server/src/dev/runner.ts': direct,
    'frontend/scripts/check.mjs': direct,
  }
  for (const [file, source] of Object.entries(allowed)) {
    assert.deepEqual(
      directCalls([file], () => source),
      [],
      file,
    )
  }
})
