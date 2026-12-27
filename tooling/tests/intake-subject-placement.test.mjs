import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'
import { PACKAGES, checkPackages } from '../test-placement/check.cjs'
import { intakeAppAssemblyRule, intakeUnitRule } from '../test-placement/eslint.mjs'
import rules from '../test-placement/intake-rules.cjs'

const root = resolve(import.meta.dirname, '../..')
const scripts = {
  'test:unit':
    "node --test 'src/**/!(*.policy|*.integration|*.functional).test.ts' 'tests/**/!(*.policy|*.integration|*.functional).test.ts'",
  'test:policy': "node --test 'src/**/*.policy.test.ts' 'tests/**/*.policy.test.ts'",
  'test:pg': "node --test 'src/**/*.integration.test.ts' 'tests/**/*.integration.test.ts'",
  'test:functional:parallel':
    "node --test 'src/**/*.functional.test.ts' 'tests/**/*.functional.test.ts'",
}
const SERVER = "import { createServer } from '#/api/server.ts'"
const listed = 'tests/a/flow.functional.test.ts'
const crossArea = { file: listed, reason: 'cross-area', areas: ['a', 'b'], why: 'a feeds b' }

/** A repository with an intake package, checked with the subject placement rules on or off. */
function check(t, files, { register, subjectPlacement = true } = {}) {
  const repository = mkdtempSync(join(tmpdir(), 'intake-subject-'))
  t.after(() => rmSync(repository, { recursive: true, force: true }))
  const tree = {
    'intake-server/package.json': JSON.stringify({ scripts, imports: { '#test/*': './tests/*' } }),
    'intake-server/src/config.ts': 'export {}',
    'intake-server/src/a/x.ts': 'export {}',
    'intake-server/src/b/y.ts': 'export {}',
    'intake-server/src/api/server.ts': 'export function createServer() {}',
    'intake-server/src/a/routes.ts': 'export function registerA() {}\nexport const pure = 1',
    'intake-server/src/a/credential-routes.ts': 'export function registerCredentials() {}',
    'intake-server/tests/support/app.ts': `${SERVER}\nexport const app = createServer`,
    'intake-server/tests/support/db.ts': "import pg from 'pg'\nexport default pg",
    'intake-server/tests/support/process.ts':
      "import cp from 'node:child_process'\nexport default cp",
    'intake-server/scripts/tool.cjs': '',
    'tooling/deployment/tests/dispatch/smoke.sh': 'test_file tests/agents/vm.functional.test.ts\n',
    ...Object.fromEntries(
      Object.entries(files).map(([path, source]) => ['intake-server/' + path, source]),
    ),
  }
  if (register !== undefined) {
    tree['intake-server/tests/placement.json'] = JSON.stringify(register)
  }
  for (const [path, source] of Object.entries(tree)) {
    const file = join(repository, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }
  const result = checkPackages([
    {
      ...PACKAGES.find((pkg) => pkg.name === 'intake-server'),
      directory: join(repository, 'intake-server'),
      subjectPlacement,
    },
  ])
  return result.findings.map((finding) => finding.rule + ' ' + finding.file)
}

test('a listed test under tests/ passes and an unlisted one fails', (t) => {
  assert.deepEqual(check(t, { [listed]: '' }, { register: [crossArea] }), [])
  assert.deepEqual(check(t, { [listed]: '' }, { register: [] }), ['unlisted-tests-file ' + listed])
  assert.deepEqual(check(t, { [listed]: '' }), ['unlisted-tests-file ' + listed])
  assert.deepEqual(check(t, { 'src/a/x.test.ts': '' }, { register: [] }), [])
})

test('only a functional test may sit under tests/, whatever the register says', (t) => {
  const moved = (name) => {
    const file = 'tests/a/' + name
    const source = name.includes('integration') ? "import '#test/support/db.ts'" : ''
    return check(t, { [file]: source }, { register: [{ ...crossArea, file }] })
  }
  for (const name of ['flow.functional.test.ts', 'flow.functional.serial.test.ts']) {
    assert.deepEqual(
      moved(name).filter((finding) => finding.startsWith('belongs-in-src')),
      [],
    )
  }
  for (const name of ['flow.test.ts', 'flow.policy.test.ts', 'flow.integration.test.ts']) {
    assert.deepEqual(moved(name), ['belongs-in-src tests/a/' + name])
  }
  // Beside a support module, a test is still a test.
  assert.deepEqual(check(t, { 'tests/support/app.test.ts': '' }, { register: [] }), [
    'belongs-in-src tests/support/app.test.ts',
    'unlisted-tests-file tests/support/app.test.ts',
  ])
})

test('the register rules are off until the package turns them on', (t) => {
  assert.deepEqual(check(t, { [listed]: SERVER }, { subjectPlacement: false }), [])
})

test('an entry whose file is missing is stale', (t) => {
  assert.deepEqual(check(t, {}, { register: [crossArea] }), ['stale-placement-entry ' + listed])
})

test('a cross-area entry needs two real areas', (t) => {
  const withAreas = (areas) => check(t, { [listed]: '' }, { register: [{ ...crossArea, areas }] })
  assert.deepEqual(withAreas(['a', '.']), [])
  for (const areas of [['a'], ['a', 'a'], ['a', 'missing'], ['a', 'config.ts'], undefined]) {
    assert.deepEqual(withAreas(areas), ['invalid-placement-entry ' + listed], String(areas))
  }
})

test('an outside-src entry names an existing subject outside src', (t) => {
  const withSubject = (subject) =>
    check(
      t,
      { [listed]: '' },
      { register: [{ file: listed, reason: 'outside-src', subject, why: 'tests the tool' }] },
    )
  assert.deepEqual(withSubject('intake-server/scripts/tool.cjs'), [])
  for (const subject of [
    'intake-server/src/a/x.ts',
    'intake-server/scripts/missing.cjs',
    '../outside',
    undefined,
  ]) {
    assert.deepEqual(withSubject(subject), ['invalid-placement-entry ' + listed], String(subject))
  }
})

test('an entry needs a known reason, a why and one line per file', (t) => {
  const withEntries = (entries) => check(t, { [listed]: '' }, { register: entries })
  assert.deepEqual(withEntries([{ ...crossArea, reason: 'other' }]), [
    'invalid-placement-entry ' + listed,
  ])
  assert.deepEqual(withEntries([{ ...crossArea, why: '' }]), ['invalid-placement-entry ' + listed])
  assert.deepEqual(withEntries([crossArea, crossArea]), ['invalid-placement-entry ' + listed])
})

test('a register that is not a list of entries is refused whole', (t) => {
  for (const register of [{}, [null], [listed], 'text']) {
    assert.deepEqual(check(t, { [listed]: '' }, { register }), [
      'invalid-placement-entry tests/placement.json',
    ])
  }
  assert.deepEqual(check(t, { [listed]: '', 'tests/placement.json': '[' }), [
    'invalid-placement-entry tests/placement.json',
  ])
})

test('a vm-mounted entry is one a deployment smoke script names', (t) => {
  const entry = (file) => ({ file, reason: 'vm-mounted', why: 'the image mounts it' })
  const mounted = 'tests/agents/vm.functional.test.ts'
  const process = "import '#test/support/process.ts'"
  assert.deepEqual(check(t, { [mounted]: process }, { register: [entry(mounted)] }), [])
  const other = 'tests/agents/other.functional.test.ts'
  assert.deepEqual(check(t, { [other]: process }, { register: [entry(other)] }), [
    'unmounted-vm-entry ' + other,
  ])
})

const unit = 'src/a/x.test.ts'
const assembling = {
  'the server': SERVER,
  'a register name from routes.ts': "import { registerA } from '#/a/routes.ts'",
  'a register name from a -routes.ts module':
    "import { registerCredentials } from '#/a/credential-routes.ts'",
  'a namespace import of a route module': "import * as routes from '#/a/routes.ts'",
  'a relative route module': "import { registerA } from './routes.ts'",
  'a destructured dynamic import of a register name':
    "const { registerA } = await import('#/a/routes.ts')",
  'a dynamic import whose names are not read': "const routes = await import('#/a/routes.ts')",
  'support that builds the server': "import { app } from '#test/support/app.ts'",
}
for (const [name, source] of Object.entries(assembling)) {
  test('a unit or policy file may not import ' + name, (t) => {
    assert.deepEqual(check(t, { [unit]: source }), ['unit-assembles-app ' + unit])
    const policy = 'src/a/x.policy.test.ts'
    assert.deepEqual(check(t, { [policy]: source }), ['unit-assembles-app ' + policy])
    assert.deepEqual(check(t, { 'src/a/x.integration.test.ts': source }), [])
    assert.deepEqual(check(t, { [unit]: source }, { subjectPlacement: false }), [])
  })
}

const pure = {
  'a type-only import of the server': "import type { createServer } from '#/api/server.ts'",
  'a pure helper from a route module': "import { pure } from '#/a/routes.ts'",
  'a destructured dynamic import of a pure helper':
    "const { pure } = await import('#/a/routes.ts')",
  'Fastify alone': "import Fastify from 'fastify'",
}
for (const [name, source] of Object.entries(pure)) {
  test('a unit file may import ' + name, (t) => {
    assert.deepEqual(check(t, { [unit]: source }), [])
  })
}

test('an integration file needs a database or the assembled app', (t) => {
  const integration = 'src/a/x.integration.test.ts'
  const rulesFor = (source, options) => check(t, { [integration]: source }, options)
  assert.deepEqual(rulesFor(SERVER), [])
  assert.deepEqual(rulesFor("import '#test/support/db.ts'"), [])
  assert.deepEqual(rulesFor("import pg from 'pg'"), [])
  assert.deepEqual(rulesFor(''), ['pg-without-db ' + integration])
  assert.deepEqual(rulesFor("import Fastify from 'fastify'"), ['pg-without-db ' + integration])
  assert.deepEqual(rulesFor(SERVER + "\nimport '#test/support/process.ts'"), [
    'integration-reaches-process ' + integration,
  ])
  assert.deepEqual(rulesFor(SERVER, { subjectPlacement: false }), ['pg-without-db ' + integration])
})

async function lint(source, rule) {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { '@typescript-eslint': tseslint.plugin },
        rules: rule,
      },
    ],
  })
  const [result] = await eslint.lintText(source + '\n', { filePath: 'x.test.ts' })
  return result.messages.map((message) => message.ruleId)
}

test('ESLint refuses the server and register names in an intake unit file', async () => {
  const refused = ['@typescript-eslint/no-restricted-imports']
  for (const source of [
    SERVER,
    "import { registerA } from '#/a/routes.ts'",
    "import { registerCredentials } from '#/agents/credentials/credential-routes.ts'",
    "import * as routes from '#/a/routes.ts'",
  ]) {
    assert.deepEqual(await lint(source, intakeAppAssemblyRule), refused, source)
  }
  for (const source of [
    "import type { createServer } from '#/api/server.ts'",
    "import { pure } from '#/a/routes.ts'",
    "import Fastify from 'fastify'",
  ]) {
    assert.deepEqual(await lint(source, intakeAppAssemblyRule), [], source)
  }
  const spawn = "import { spawn } from 'node:child_process'"
  assert.deepEqual(await lint(spawn, intakeAppAssemblyRule), refused)
})

test('the real intake package has the subject placement rules on', async () => {
  assert.equal(rules.subjectPlacement, true)
  const intake = PACKAGES.find((pkg) => pkg.name === 'intake-server')
  assert.equal(intake.subjectPlacement, rules.subjectPlacement)
  const refused = ['@typescript-eslint/no-restricted-imports']
  assert.deepEqual(await lint(SERVER, intakeUnitRule), refused)
  const eslint = new ESLint({ cwd: root })
  const filePath = join(root, 'intake-server/src/a/x.test.ts')
  const [result] = await eslint.lintText(SERVER + '\n', { filePath })
  assert.deepEqual(
    result.messages.map((message) => message.ruleId),
    refused,
  )
})
