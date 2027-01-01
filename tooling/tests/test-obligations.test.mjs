import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '../..')
const tool = (name) => require(join(root, 'tooling/test-obligations', name))
const ts = require('typescript')

const { check, GAP_LIST, KINDS, update } = tool('check.cjs')
const { classOf, exportsOnlyRegisters } = tool('classify.cjs')
const { parseGapList, formatGapList } = tool('gap-list.cjs')
const { inventory, isInventoryFile } = tool('inventory.cjs')
const { isUnitLevelTest, projectOfTest } = tool('levels.cjs')
const { carriedFiles, movedLines } = tool('moved.cjs')
const { packageObligations, unitObligations } = tool('obligations.cjs')
const { parseRegister } = tool('register.cjs')
const { writtenLines } = tool('written.cjs')
const { renderSummary, writtenLinesResult } = tool('written-lines.cjs')
const { runtimeImports } = tool('imports.cjs')

const LOGIC = 'export function add(a: number, b: number) {\n  return a + b\n}\n'
const TEST_OF = (specifier, name = 'add') =>
  `import { test } from 'vitest'\nimport { ${name} } from '${specifier}'\n\ntest('runs', () => {\n  ${name}(1, 2)\n})\n`

function write(directory, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), text)
  }
}

function git(directory, ...args) {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8' })
}

/** A repository whose first commit holds `files`, with `origin/main` at that commit. */
function repository(t, files) {
  const directory = mkdtempSync(join(tmpdir(), 'test-obligations-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  write(directory, files)
  git(directory, 'init', '--quiet', '--initial-branch=main')
  git(directory, 'config', 'user.email', 'fixture@example.invalid')
  git(directory, 'config', 'user.name', 'fixture')
  git(directory, 'add', '--all')
  git(directory, 'commit', '--quiet', '--message', 'base')
  git(directory, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  return directory
}

/** The list as `--update` writes it. */
const listOf = (...files) =>
  formatGapList(
    KINDS,
    files.map((file) => ({ file, kind: 'unit-test' })),
  )

const rules = (result) =>
  result.violations.map((violation) => `${violation.rule} ${violation.file}`)

// ----- the inventory -----

test('the inventory is the source under src, without tests, declarations, test support, fixtures and generated code', (t) => {
  const directory = repository(t, {
    'frontend/src/app.tsx': LOGIC,
    'frontend/src/app.test.tsx': '',
    'frontend/src/vite-env.d.ts': '',
    'frontend/src/test/server.ts': LOGIC,
    'frontend/src/test-setup.ts': LOGIC,
    'frontend/src/media/fixtures/EvidenceDragProof.tsx': LOGIC,
    'frontend/src/theme/generated/tokens.ts': 'export const tokens = {}\n',
    'frontend/scripts/build.mjs': '',
    'contracts/src/capture.ts': LOGIC,
    'contracts/src/capture.contract.test.ts': '',
    'contracts/generated/client.ts': LOGIC,
    'contracts/tests/support/world.ts': LOGIC,
  })
  assert.deepEqual(inventory(directory, 'frontend'), ['src/app.tsx'])
  assert.deepEqual(inventory(directory, 'contracts'), ['src/capture.ts'])
  assert.deepEqual(inventory(directory, 'test-kit'), [])
  assert.equal(isInventoryFile('frontend', 'src/test-setup.ts'), false)
  assert.equal(isInventoryFile('frontend', 'src/test-setup-helpers.ts'), true)
})

/** The string elements of an object literal's array property; a spread element is left out. */
function strings(object, name) {
  const property = object.properties.find((candidate) => candidate.name?.getText() === name)
  return property ? property.initializer.elements.filter(ts.isStringLiteral).map((e) => e.text) : []
}

/** The coverage globs and each project's file globs, as `frontend/vite.config.ts` writes them. */
function frontendConfig(text) {
  const source = ts.createSourceFile('vite.config.ts', text, ts.ScriptTarget.Latest, true)
  const found = { coverage: null, projects: {} }

  function visit(node) {
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.initializer)) {
      const name = node.name.getText()
      const object = node.initializer
      if (name === 'coverage') {
        found.coverage = {
          include: strings(object, 'include'),
          exclude: strings(object, 'exclude'),
        }
      }
      const project = object.properties.find((candidate) => candidate.name?.getText() === 'name')
      if (name === 'test' && project && ts.isStringLiteral(project.initializer)) {
        found.projects[project.initializer.text] = {
          include: strings(object, 'include'),
          exclude: strings(object, 'exclude'),
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return found
}

test('each coverage config counts the inventory', () => {
  const { PACKAGES } = tool('inventory.cjs')
  for (const name of ['contracts', 'test-kit', 'media-decoder', 'intake-server']) {
    const config = readFileSync(join(root, PACKAGES[name].directory, 'vitest.config.ts'), 'utf8')
    // The shared settings take their globs from the inventory, which the coverage tests hold.
    assert.match(config, new RegExp(`coverage: coverage\\.coverageConfig\\('${name}'\\)`), name)
    assert.doesNotMatch(config, /\b(?:include|exclude):/, `${name}: globs of its own`)
  }
  // The frontend's config is also its build's, so it holds the globs and this holds them equal.
  const { coverage, projects } = frontendConfig(
    readFileSync(join(root, 'frontend/vite.config.ts'), 'utf8'),
  )
  assert.deepEqual(coverage, tool('inventory.cjs').coverageGlobs('frontend'))
  assert.deepEqual(projects, tool('levels.cjs').FRONTEND_PROJECTS)
})

// ----- classes -----

test('a file with a function, a class or a statement that runs is logic', () => {
  for (const text of [
    'export function f() {}\n',
    'function f() {}\n',
    'export default function () {}\n',
    'export class A {}\n',
    'export const f = () => 1\n',
    'const f = function () {}\n',
    'export const f = (async () => 1) satisfies Runner\n',
    'export default () => 1\n',
    'const a = 1,\n  f = () => a\n',
    'let count = 0\n',
    'main()\n',
    'if (process.env.X) {\n  start()\n}\n',
    'export const A = class {}\n',
  ]) {
    assert.equal(classOf(text, 'x.ts'), 'logic', text)
  }
})

test('a file of imports, exports, types and consts that are not functions is declarations', () => {
  for (const text of [
    '',
    "'use client'\n",
    "import { a } from './a.ts'\nexport { a }\nexport * from './b.ts'\n",
    'export type A = { run(): void }\nexport interface B {\n  run(): void\n}\n',
    'export const LIMIT = 5\nexport const NAMES = ["a", "b"] as const\n',
    'export enum Kind {\n  A,\n}\n',
    'declare function later(): void\ndeclare const X: number\n',
    'export default { a: 1 }\n',
    // The call's callbacks do not make the file logic: the rule reads top-level statements only.
    "export const StockEdit = object({\n  price: string().refine((value) => value !== ''),\n})\n",
    // An effectful initializer is the rule's accepted limit.
    'export const pool = openPool()\n',
  ]) {
    assert.equal(classOf(text, 'x.ts'), 'declarations', text)
  }
})

test('a file whose functions only pass their own parameters on is forwarding', () => {
  const imports =
    "import first, { check, g, h, insertOne, readOne, selectAll, selectOne } from './a.repository.ts'\nimport * as store from './b.repository.ts'\n"
  for (const text of [
    'export function read(client, id) {\n  return selectOne(client, id)\n}\n',
    "export async function queue(client, id) {\n  await insertOne(client, id, 'queued', 1, null)\n}\n",
    'export const read = (client) => selectAll(client)\nexport const LIMIT = 5\n',
    'export default (id: string) => readOne(id)\n',
    'export const FIRST = 1n\nexport const read = (id) => first(id, 0n)\nexport { type Row } from "./a.repository.ts"\n',
    'export const read = (id) => first(id)\nexport interface Read {}\nexport type Id = string\nexport type { Row } from "./a.repository.ts"\n',
    'export function f(a: 1): 1\nexport function f(a: 2): 2\nexport function f(a: any) {\n  return g(a)\n}\n',
    'export function read(...args) {\n  return store.read(...args)\n}\n',
  ]) {
    assert.equal(classOf(`${imports}${text}`, 'x.ts'), 'forwarding', text)
  }
  for (const text of [
    // Two steps, a value worked out, a default, or a value from elsewhere is logic.
    'export function f(a) {\n  check(a)\n  return g(a)\n}\n',
    'export function f(a) {\n  return g(a.id)\n}\n',
    'export function f(a) {\n  return g(a + 1)\n}\n',
    'export function f(a = 1) {\n  return g(a)\n}\n',
    'export function f({ a }) {\n  return g(a)\n}\n',
    'export function f(a) {\n  return g(a, LIMIT)\n}\n',
    'export function f(a) {\n  return g(a) ?? 0\n}\n',
    'export function f(a) {\n  return a.run()\n}\n',
    'export function f(a) {\n  return store?.read(a)\n}\n',
    'export function f(a) {\n  return g?.(a)\n}\n',
    'export default class {}\n',
    'export function f(a) {\n  return a(1)\n}\n',
    'export function f(a) {\n  return g(h(a))\n}\n',
    'export function f(a) {}\n',
    'export function f(a) {\n  return a\n}\n',
    // One function with logic makes the file logic, and so does a statement that runs.
    'export const f = (a) => g(a)\nexport const h = (a) => a.id\n',
    'export const f = (a) => g(a)\nstart()\n',
    'export let f = (a) => g(a)\n',
    // The file's own state or helper is not an import, and a member of an import may be state.
    'const kept = new Set()\nexport function f(a) {\n  return kept.has(a)\n}\n',
    'export function f(a) {\n  return g.has(a)\n}\n',
    'const own = make()\nexport const f = (a) => own(a)\n',
    'export const f = (a) => g(a)\nexport const made = make()\n',
    'export const f = (a) => g(a)\nexport const alias = g\n',
    'export const f = (a) => g(a)\nexport { type Row, h }\n',
    'export const f = (a) => g(a)\nconst [made = make()] = ""\n',
    'export const f = function g(a) {\n  return g(a)\n}\n',
    'export const f = function again() {\n  return g(again)\n}\n',
    "export const f = (a) => g(a)\nexport { h } from './h.ts'\n",
  ]) {
    assert.equal(classOf(`${imports}${text}`, 'x.ts'), 'logic', text)
  }
})

test('a file that makes a React context and only reads it is forwarding', () => {
  const imports = "import { createContext, useContext, useMemo } from 'react'\n"
  const made = 'export const Shown = createContext<string | undefined>(undefined)\n'
  const read = 'export function useShown() {\n  return useContext(Shown)\n}\n'
  for (const text of [
    `${made}${read}`,
    'export const Shown = createContext({ on: false, set: () => {} })\nexport const useShown = () => useContext(Shown)\n',
    `${made}const Other = createContext(1)\n${read}export function useOther() {\n  return useContext(Other)\n}\n`,
  ]) {
    assert.equal(classOf(`${imports}${text}`, 'x.ts'), 'forwarding', text)
  }
  for (const text of [
    // Refusing a missing provider, or working anything out, is logic.
    `${made}export function useShown() {\n  const shown = useContext(Shown)\n  if (!shown) {\n    throw new Error('x')\n  }\n  return shown\n}\n`,
    `${made}export function useShown() {\n  return useContext(Shown) ?? ''\n}\n`,
    // Only a context is read this way, only by useContext, and only one the file makes here.
    `${made}export function useShown() {\n  return useMemo(Shown)\n}\n`,
    `const Shown = other()\n${read}`,
    `let Shown = createContext(1)\n${read}`,
  ]) {
    assert.equal(classOf(`${imports}${text}`, 'x.ts'), 'logic', text)
  }
  // The names must be React's, or at least imported.
  assert.equal(classOf(`function createContext() {}\n${made}${read}`, 'x.ts'), 'logic')
})

test('a file whose components always return the same markup owes no unit test', () => {
  const imports =
    "import styled from 'styled-components'\nimport { space } from './tokens'\nimport { Block, save } from './ui'\n"
  const styles = "const ROWS = ['a', 'b']\nconst Row = styled.div`\n  gap: ${space[4]};\n`\n"
  const component = (jsx) => `${imports}${styles}export function Shown() {\n  return ${jsx}\n}\n`
  for (const text of [
    component('<Row />'),
    component('<Row aria-hidden="true">Loading {/* why */}<Block width={space[2]} /></Row>'),
    component('<>{ROWS.map((row) => (<Block key={row} />))}</>'),
    `${component('<Row />')}const Card = styled(Block)\`color: red;\`\nexport type Of = string\n`,
  ]) {
    assert.equal(classOf(text, 'Shown.tsx'), 'markup', text)
  }
  for (const text of [
    // A choice, a handler, a ref, a computed value or a spread.
    component('ROWS.length ? <Row /> : null'),
    component('<Row>{ROWS.length && <Block />}</Row>'),
    component('<Row onClick={save} />'),
    component('<Row ref={save} />'),
    component('<form action={save} />'),
    component('<button formAction={save} />'),
    component('<Block>{save()}</Block>'),
    component('<Block {...space} />'),
    component('<Block>{ROWS.map(save)}</Block>'),
    component('<Block>{ROWS.map((row) => <b>{row.trim()}</b>)}</Block>'),
    component('<Block>{space.map((row) => <b key={row} />)}</Block>'),
    component('<Block>{unknown}</Block>'),
    // A prop, a hook, state, or a style that reads props.
    `${imports}export function Shown({ rows }) {\n  return <Block />\n}\n`,
    `${imports}export function Shown() {\n  save()\n  return <Block />\n}\n`,
    `${component('<Row />')}let open = false\n`,
    `${component('<Row />')}save()\n`,
    `${component('<Row />')}const Card = styled.div\`gap: ${'${({ gap }) => gap}'};\`\n`,
    `${component('<Row />')}const Card = save\`gap: 1px;\`\n`,
    `${component('<Row />')}const Card = styled(save())\`gap: 1px;\`\n`,
    // An import run for what it does.
    `import './start'\n${component('<Row />')}`,
    `${component('<Row />')}export function useShown() {\n  return 'a'\n}\n`,
  ]) {
    assert.equal(classOf(text, 'Shown.tsx'), 'logic', text)
  }
})

test('a component file is read as TSX, and a file that does not parse is refused by name', () => {
  assert.equal(classOf('export function A({ a }) {\n  return <b>{a}</b>\n}\n', 'A.tsx'), 'logic')
  assert.throws(() => classOf('export function (\n', 'broken.ts'), /broken\.ts/)
})

// ----- which tests are unit tests -----

test('the kind of a test comes from the tooling that runs it', () => {
  assert.equal(projectOfTest('intake-server', 'src/log.contract.test.ts'), 'unit')
  assert.equal(isUnitLevelTest('intake-server', 'src/log.contract.test.ts'), true)
  assert.equal(isUnitLevelTest('intake-server', 'src/capture/routes.integration.test.ts'), false)
  assert.equal(isUnitLevelTest('intake-server', 'src/agents/worker.functional.test.ts'), false)
  assert.equal(isUnitLevelTest('media-decoder', 'src/logo-match.policy.test.ts'), false)
  assert.equal(isUnitLevelTest('media-decoder', 'src/logo-match.test.ts'), true)
  assert.equal(isUnitLevelTest('contracts', 'src/capture.contract.test.ts'), true)
  assert.equal(isUnitLevelTest('contracts', 'src/validation-equivalence.deep.test.ts'), false)
  assert.equal(isUnitLevelTest('contracts', 'src/client.integration.test.ts'), false)
  // Kept on the built-in runner, and still a unit test.
  assert.equal(isUnitLevelTest('test-kit', 'src/owned.test.ts'), true)
  assert.equal(isUnitLevelTest('test-kit', 'src/io.integration.test.ts'), false)
  // No project of a Node package collects a .tsx test, so it is no test of any level.
  assert.equal(projectOfTest('intake-server', 'src/subject.test.tsx'), null)
  assert.equal(isUnitLevelTest('intake-server', 'src/subject.test.tsx'), false)
  assert.equal(isUnitLevelTest('frontend', 'src/lib/money.test.ts'), true)
  assert.equal(isUnitLevelTest('frontend', 'src/lib/focus.dom.test.ts'), true)
  assert.equal(isUnitLevelTest('frontend', 'src/components/Button.test.tsx'), true)
  assert.equal(isUnitLevelTest('frontend', 'src/pages/Batch.feature.test.tsx'), false)
  assert.equal(isUnitLevelTest('frontend', 'src/lib/imports.policy.test.ts'), false)
})

// ----- run-time imports -----

test('run-time imports leave out types and include re-exports and literal dynamic imports', () => {
  const text = [
    "import a from './a.ts'",
    "import type { B } from './b.ts'",
    "import { type C } from './c.ts'",
    "import { type D, e } from './e.ts'",
    "import './f.ts'",
    "export { g } from './g.ts'",
    "export type { H } from './h.ts'",
    "export * from './i.ts'",
    "const j = await import('./j.ts')",
    "const k = require('./k.cjs')",
    'const l = await import(name)',
    "import * as m from './m.ts'",
    "import type * as n from './n.ts'",
    '',
  ].join('\n')
  assert.deepEqual(runtimeImports(text, 'x.ts'), [
    './a.ts',
    './e.ts',
    './f.ts',
    './g.ts',
    './i.ts',
    './j.ts',
    './k.cjs',
    './m.ts',
  ])
})

// ----- the unit test beside a file -----

function obligations(t, files, name = 'intake-server') {
  const directory = repository(t, files)
  return Object.fromEntries(unitObligations(directory, name).map((entry) => [entry.file, entry]))
}

test('a logic file is met by a unit test beside it that reaches it, and declarations owe nothing', (t) => {
  const found = obligations(t, {
    'intake-server/src/money.ts': LOGIC,
    'intake-server/src/money.test.ts': TEST_OF('./money.ts'),
    'intake-server/src/alone.ts': LOGIC,
    'intake-server/src/names.ts': 'export const NAMES = ["a"]\n',
  })
  assert.equal(found['src/money.ts'].met, true)
  assert.deepEqual(found['src/money.ts'].tests, ['src/money.test.ts'])
  assert.equal(found['src/alone.ts'].met, false)
  assert.match(found['src/alone.ts'].why, /no unit test beside it/)
  assert.equal(found['src/names.ts'], undefined)
})

test('the longer stem owns a test, and a behaviour after the stem still belongs to the file', (t) => {
  const found = obligations(t, {
    'intake-server/src/sessions.ts': LOGIC,
    'intake-server/src/sessions.service.ts': LOGIC,
    'intake-server/src/sessions.service.test.ts': TEST_OF('./sessions.service.ts'),
    'intake-server/src/sessions.service.supported.test.ts': TEST_OF('./sessions.service.ts'),
  })
  assert.deepEqual(found['src/sessions.service.ts'].tests, [
    'src/sessions.service.supported.test.ts',
    'src/sessions.service.test.ts',
  ])
  assert.equal(found['src/sessions.service.ts'].met, true)
  assert.equal(found['src/sessions.ts'].met, false)
  assert.deepEqual(found['src/sessions.ts'].tests, [])
})

test('a test beside a file that does not reach it at run time does not meet it', (t) => {
  const found = obligations(t, {
    'intake-server/src/unimported.ts': LOGIC,
    'intake-server/src/unimported.test.ts': TEST_OF('./other.ts'),
    'intake-server/src/other.ts': LOGIC,
    'intake-server/src/typed.ts': LOGIC,
    'intake-server/src/typed.test.ts':
      "import { test } from 'vitest'\nimport type { add } from './typed.ts'\n\ntest('x', () => {\n  const f: typeof add | null = null\n  void f\n})\n",
    'intake-server/src/through.ts': LOGIC,
    'intake-server/src/through.test.ts': TEST_OF('#test/support/world.ts', 'world'),
    'intake-server/tests/support/world.ts':
      "import { add } from '#/through.ts'\n\nexport const world = add\n",
    'intake-server/src/audited.ts': LOGIC,
    'intake-server/src/audited.policy.test.ts': TEST_OF('./audited.ts'),
    'intake-server/src/routes.ts': LOGIC,
    'intake-server/src/routes.integration.test.ts': TEST_OF('./routes.ts'),
    'intake-server/src/log.ts': LOGIC,
    'intake-server/src/log.contract.test.ts': TEST_OF('./log.ts'),
  })
  assert.equal(found['src/unimported.ts'].met, false)
  assert.match(found['src/unimported.ts'].why, /does not import it at run time/)
  assert.equal(found['src/typed.ts'].met, false)
  assert.match(found['src/typed.ts'].why, /does not import it at run time/)
  assert.equal(found['src/through.ts'].met, true, 'reached through a support module')
  assert.equal(found['src/audited.ts'].met, false)
  assert.match(found['src/audited.ts'].why, /audited\.policy\.test\.ts is not a unit test/)
  assert.equal(found['src/routes.ts'].met, false)
  assert.equal(
    found['src/log.ts'].met,
    true,
    'a contract behaviour in the intake server is a unit test',
  )
})

test('the frontend resolves its alias and extensionless imports', (t) => {
  const found = obligations(
    t,
    {
      'frontend/src/lib/money.ts': LOGIC,
      'frontend/src/lib/money.test.ts': TEST_OF('#/lib/money'),
      'frontend/src/components/Button.tsx':
        'export function Button({ label }) {\n  return label\n}\n',
      'frontend/src/components/Button.test.tsx': TEST_OF('./Button', 'Button'),
      'frontend/src/components/index.ts': "export { Button } from './Button'\n",
      'frontend/src/components/Card.tsx': 'export function Card({ label }) {\n  return label\n}\n',
      'frontend/src/components/Card.feature.test.tsx': TEST_OF('./Card', 'Card'),
    },
    'frontend',
  )
  assert.equal(found['src/lib/money.ts'].met, true)
  assert.equal(found['src/components/Button.tsx'].met, true)
  assert.equal(found['src/components/Card.tsx'].met, false)
  assert.equal(found['src/components/index.ts'], undefined)
})

// ----- moved lines -----

test('a run of three or more lines counts as moved once, whatever its indentation', () => {
  const removed = [['function a() {', '  return 1', '}'], ['return null']]
  const added = [
    '  function a() {',
    '    return 1',
    '  }',
    '',
    'return null',
    'function a() {',
    '  return 1',
    '}',
  ]
  assert.deepEqual(movedLines(added, removed), [
    true,
    true,
    true,
    false,
    false,
    false,
    false,
    false,
  ])
})

test('a short run, and blank lines alone, are not a move', () => {
  assert.deepEqual(movedLines(['a()', 'b()'], [['a()', 'b()']]), [false, false])
  assert.deepEqual(movedLines(['', '', ''], [['', '', '']]), [false, false, false])
  assert.deepEqual(movedLines(['a()', '', 'b()', 'c()'], [['a()', '', 'b()', 'c()']]), [
    true,
    true,
    true,
    true,
  ])
})

// ----- the gap list -----

test('the gap list is a header naming its kinds and one sorted line per file and kind', () => {
  const text = formatGapList(
    ['unit-test'],
    [
      { file: 'intake-server/src/b.ts', kind: 'unit-test' },
      { file: 'contracts/src/a.ts', kind: 'unit-test' },
    ],
  )
  const parsed = parseGapList(text)
  assert.deepEqual(parsed.errors, [])
  assert.deepEqual(parsed.kinds, ['unit-test'])
  assert.deepEqual(parsed.entries, [
    { file: 'contracts/src/a.ts', kind: 'unit-test' },
    { file: 'intake-server/src/b.ts', kind: 'unit-test' },
  ])
  assert.equal(formatGapList(parsed.kinds, parsed.entries), text)
})

test('a gap list that is malformed, unsorted or repeats a line says so', () => {
  const header = '# kinds: unit-test\n'
  assert.match(parseGapList('contracts/src/a.ts unit-test\n').errors.join(), /no "# kinds:" line/)
  assert.match(parseGapList(`${header}contracts/src/a.ts\n`).errors.join(), /line 2/)
  assert.match(
    parseGapList(
      `${header}contracts/src/b.ts unit-test\ncontracts/src/a.ts unit-test\n`,
    ).errors.join(),
    /not sorted/,
  )
  assert.match(
    parseGapList(
      `${header}contracts/src/a.ts unit-test\ncontracts/src/a.ts unit-test\n`,
    ).errors.join(),
    /repeated/,
  )
})

// ----- the check -----

const LISTED = {
  'intake-server/src/old.ts': LOGIC,
  'intake-server/src/tested.ts': LOGIC,
  'intake-server/src/tested.test.ts': TEST_OF('./tested.ts'),
  [GAP_LIST]:
    '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\nintake-server/src/old.ts unit-test\n',
}

test('the check passes when every logic file has its test or is on the list', (t) => {
  const directory = repository(t, LISTED)
  const result = check({ root: directory })
  assert.deepEqual(result.violations, [])
  assert.equal(result.comparison.readable, true)
})

test('a new logic file with no test is reported, and so is one whose test does not import it', (t) => {
  const directory = repository(t, LISTED)
  write(directory, {
    'intake-server/src/fresh.ts': LOGIC,
    'intake-server/src/shy.ts': LOGIC,
    'intake-server/src/shy.test.ts': TEST_OF('./tested.ts'),
    'intake-server/src/guarded.ts': LOGIC,
    'intake-server/src/guarded.policy.test.ts': TEST_OF('./guarded.ts'),
    'intake-server/src/covered.ts': LOGIC,
    'intake-server/src/covered.test.ts': TEST_OF('./covered.ts'),
  })
  assert.deepEqual(rules(check({ root: directory })), [
    'no-unit-test intake-server/src/fresh.ts',
    'no-unit-test intake-server/src/guarded.ts',
    'no-unit-test intake-server/src/shy.ts',
  ])
})

test('an entry for a file that is gone, or that has its test, is stale', (t) => {
  const directory = repository(t, LISTED)
  write(directory, { 'intake-server/src/old.test.ts': TEST_OF('./old.ts') })
  assert.deepEqual(rules(check({ root: directory })), ['stale-entry intake-server/src/old.ts'])
  rmSync(join(directory, 'intake-server/src/old.ts'))
  rmSync(join(directory, 'intake-server/src/old.test.ts'))
  assert.deepEqual(rules(check({ root: directory })), ['stale-entry intake-server/src/old.ts'])
  update({ root: directory })
  assert.deepEqual(check({ root: directory }).violations, [])
  assert.equal(readFileSync(join(directory, GAP_LIST), 'utf8'), listOf())
})

test('a hand-added entry for a new file that holds no moved code is reported', (t) => {
  const directory = repository(t, LISTED)
  write(directory, {
    'intake-server/src/fresh.ts': LOGIC,
    [GAP_LIST]:
      '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\nintake-server/src/fresh.ts unit-test\nintake-server/src/old.ts unit-test\n',
  })
  assert.deepEqual(rules(check({ root: directory })), ['new-entry intake-server/src/fresh.ts'])
  // --update does not keep it, so the file is left owing its test.
  update({ root: directory })
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/fresh.ts'])
})

test('an existing file that gains its first function gets the test, not an entry', (t) => {
  const directory = repository(t, {
    ...LISTED,
    'intake-server/src/names.ts': 'export const A = 1\n',
  })
  write(directory, {
    'intake-server/src/names.ts': `export const A = 1\n${LOGIC}`,
    [GAP_LIST]:
      '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\nintake-server/src/names.ts unit-test\nintake-server/src/old.ts unit-test\n',
  })
  assert.deepEqual(rules(check({ root: directory })), ['new-entry intake-server/src/names.ts'])
})

const BIG = [
  "import { helper } from './helper.ts'",
  '',
  'export function first(value: number) {',
  '  const doubled = helper(value) * 2',
  '  return doubled',
  '}',
  '',
  'export function second(value: number) {',
  '  const tripled = helper(value) * 3',
  '  return tripled',
  '}',
  '',
].join('\n')

const SPLIT_LISTED = {
  'intake-server/src/helper.ts': 'export const helper = (value: number) => value\n',
  'intake-server/src/helper.test.ts': TEST_OF('./helper.ts', 'helper'),
  'intake-server/src/big.ts': BIG,
  [GAP_LIST]:
    '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\nintake-server/src/big.ts unit-test\n',
}

const SECOND = [
  "import { helper } from './helper.ts'",
  '',
  '// Moved out of big.ts.',
  'export function second(value: number) {',
  '  const tripled = helper(value) * 3',
  '  return tripled',
  '}',
  '',
].join('\n')

const BIG_WITHOUT_SECOND = `${BIG.split('\n').slice(0, 7).join('\n')}\nexport { second } from './second.ts'\n`

test('a renamed listed file keeps its gap after --update', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  renameSync(
    join(directory, 'intake-server/src/big.ts'),
    join(directory, 'intake-server/src/large.ts'),
  )
  assert.deepEqual(rules(check({ root: directory })), [
    'no-unit-test intake-server/src/large.ts',
    'stale-entry intake-server/src/big.ts',
  ])
  update({ root: directory })
  assert.deepEqual(check({ root: directory }).violations, [])
  assert.equal(
    readFileSync(join(directory, GAP_LIST), 'utf8'),
    listOf('intake-server/src/large.ts'),
  )
})

test('a listed file split in two carries its gap when every line of the new file moved out of it', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  write(directory, {
    'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
    'intake-server/src/second.ts': SECOND,
  })
  update({ root: directory })
  assert.deepEqual(check({ root: directory }).violations, [])
  assert.equal(
    readFileSync(join(directory, GAP_LIST), 'utf8'),
    listOf('intake-server/src/big.ts', 'intake-server/src/second.ts'),
  )
})

test('a split that also adds code is reported, an export default of a new expression included', (t) => {
  for (const addition of [
    'export function third() {\n  return 3\n}\n',
    'export default { second }\n',
    'export const LIMIT = 3\n',
  ]) {
    const directory = repository(t, SPLIT_LISTED)
    write(directory, {
      'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
      'intake-server/src/second.ts': `${SECOND}\n${addition}`,
    })
    update({ root: directory })
    assert.deepEqual(
      rules(check({ root: directory })),
      ['no-unit-test intake-server/src/second.ts'],
      addition,
    )
  }
})

test('one removal carries one new file, so a second copy of the moved code gets its test', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  write(directory, {
    'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
    'intake-server/src/second.ts': SECOND,
    'intake-server/src/copy.ts': SECOND,
  })
  update({ root: directory })
  // The list's order decides which file the removal carries.
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/second.ts'])
  assert.equal(
    readFileSync(join(directory, GAP_LIST), 'utf8'),
    listOf('intake-server/src/big.ts', 'intake-server/src/copy.ts'),
  )
  // Listing both by hand is refused for the one the removal does not reach.
  write(directory, {
    [GAP_LIST]: listOf(
      'intake-server/src/big.ts',
      'intake-server/src/copy.ts',
      'intake-server/src/second.ts',
    ),
  })
  assert.deepEqual(rules(check({ root: directory })), ['new-entry intake-server/src/second.ts'])
})

test('a file that is not a move gives back the removed lines it matched', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  write(directory, {
    'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
    // Sorts before second.ts, matches the moved run, and adds a function of its own.
    'intake-server/src/extra.ts': `${SECOND}\nexport function third() {\n  return 3\n}\n`,
    'intake-server/src/second.ts': SECOND,
  })
  update({ root: directory })
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/extra.ts'])
})

test('code added after a regular expression that holds comment characters is still seen', (t) => {
  const tricky = SECOND.replace(
    '  const tripled = helper(value) * 3',
    '  const tripled = /[/*]/.test(String(value)) ? 0 : helper(value) * 3',
  )
  const directory = repository(t, {
    ...SPLIT_LISTED,
    'intake-server/src/big.ts': BIG.replace(
      '  const tripled = helper(value) * 3',
      '  const tripled = /[/*]/.test(String(value)) ? 0 : helper(value) * 3',
    ),
  })
  write(directory, {
    'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
    'intake-server/src/second.ts': tricky,
  })
  update({ root: directory })
  assert.deepEqual(check({ root: directory }).violations, [])
  write(directory, {
    'intake-server/src/second.ts': `${tricky}\nexport function third() {\n  return 3\n}\n`,
  })
  update({ root: directory })
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/second.ts'])
})

test('a comment added to a moved function, JSDoc included, does not stop the move', (t) => {
  for (const comment of ['/** Triples what the helper gives. */', '// Triples it.']) {
    const directory = repository(t, SPLIT_LISTED)
    write(directory, {
      'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
      'intake-server/src/second.ts': SECOND.replace(
        'export function second',
        `${comment}\nexport function second`,
      ),
    })
    update({ root: directory })
    assert.deepEqual(check({ root: directory }).violations, [], comment)
  }
})

test('code whose comments alone changed is not removed, so a copy of it carries no gap', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  const lines = BIG.trimEnd().split('\n')
  const start = lines.indexOf('export function second(value: number) {')
  const commented = `${lines.map((line, index) => (index >= start ? `${line} // kept` : line)).join('\n')}\n`
  write(directory, {
    'intake-server/src/big.ts': commented,
    'intake-server/src/second.ts': SECOND,
  })
  update({ root: directory })
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/second.ts'])
})

test('a comment added inside a moved function does not split the move', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  write(directory, {
    'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
    'intake-server/src/second.ts': SECOND.replace(
      '  return tripled',
      '  // Three times over.\n\n  return tripled',
    ),
  })
  update({ root: directory })
  assert.deepEqual(check({ root: directory }).violations, [])
})

const SHARED_HELPER = [
  'function clamp(value: number) {',
  '  const low = Math.max(value, 0)',
  '  return Math.min(low, 10)',
  '}',
].join('\n')

test('two listed files that share code are both renamed, whichever sorts first', (t) => {
  const imported =
    "import { helper } from './helper.ts'\n\nexport const base = (value: number) => helper(value)\n"
  const plain = `${imported}${SHARED_HELPER}\n`
  const withConstant = `${imported}${SHARED_HELPER}\nexport const LIMIT = clamp(20)\n`
  for (const [short, long] of [
    ['a-new.ts', 'b-new.ts'],
    ['b-new.ts', 'a-new.ts'],
  ]) {
    for (const [first, second] of [
      [plain, withConstant],
      [withConstant, plain],
    ]) {
      const directory = repository(t, {
        'intake-server/src/helper.ts': 'export const helper = (value: number) => value\n',
        'intake-server/src/helper.test.ts': TEST_OF('./helper.ts', 'helper'),
        'intake-server/src/one.ts': first,
        'intake-server/src/two.ts': second,
        [GAP_LIST]: listOf('intake-server/src/one.ts', 'intake-server/src/two.ts'),
      })
      rmSync(join(directory, 'intake-server/src/one.ts'))
      rmSync(join(directory, 'intake-server/src/two.ts'))
      // Moved to a directory of their own, with the import each needs rewritten on the way.
      const moved = (text) => text.replace("from './helper.ts'", "from '../helper.ts'")
      write(directory, {
        [`intake-server/src/moved/${short}`]: moved(plain),
        [`intake-server/src/moved/${long}`]: moved(withConstant),
      })
      update({ root: directory })
      assert.deepEqual(check({ root: directory }).violations, [], `${short} ${long}`)
    }
  }
})

/** A small seeded generator, so a failure replays from its seed. */
function seeded(seed) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const HELPERS = ['clamp', 'round', 'scale'].map((name) => [
  `function ${name}(value: number) {`,
  `  const next = value + ${name.length}`,
  '  return next',
  '}',
])

/** Files that share helpers, each with a function of its own and sometimes a short constant. */
function generatedFiles(random) {
  const count = 2 + Math.floor(random() * 5)
  return Array.from({ length: count }, (_, index) => [
    ...HELPERS.filter(() => random() < 0.5).flat(),
    `export function own${index}(value: number) {`,
    `  const mine = value * ${index + 2}`,
    '  return mine',
    '}',
    ...(random() < 0.5 ? [`export const LIMIT_${index} = ${index}`] : []),
  ])
}

test('seeded: every renamed file is carried, and no removal is carried twice', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = seeded(seed)
    const files = generatedFiles(random)
    const removals = files.map((lines) => ({ runs: [lines], whole: lines }))
    const candidates = files
      .map((lines, index) => ({ key: `file-${index}`, code: lines }))
      .sort(() => random() - 0.5)
    const copied = candidates[Math.floor(random() * candidates.length)]
    const withCopy = [...candidates, { ...copied, key: 'copy' }].sort(() => random() - 0.5)
    const context = `seed ${seed}: ${JSON.stringify(withCopy.map(({ key }) => key))}`

    assert.equal(carriedFiles(candidates, removals).size, files.length, context)
    // One more file than there are removals: exactly one of the two same files is left out.
    const carried = carriedFiles(withCopy, removals)
    assert.equal(carried.size, files.length, context)
    assert.equal(carried.has('copy') && carried.has(copied.key), false, context)

    // A split: the file stays, and its own function is the one run the change removed.
    const own = files[0].slice(files[0].findIndex((line) => line.startsWith('export function')))
    const block = own.slice(0, 4)
    const copies = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, index) => ({
      key: `split-${index}`,
      code: block,
    }))
    assert.equal(
      carriedFiles(copies, [{ runs: [block], whole: null }]).size,
      1,
      `seed ${seed}: ${copies.length} copies of one removed run`,
    )
  }
})

test('code that was only inside a comment of a listed file is new code when it is written out', (t) => {
  const example = [
    'export function sample(value: number) {',
    '  const doubled = value * 2',
    '  return doubled',
    '}',
  ]
  const directory = repository(t, {
    ...SPLIT_LISTED,
    'intake-server/src/big.ts': `${BIG}\n/*\n${example.join('\n')}\n*/\n`,
  })
  write(directory, {
    'intake-server/src/big.ts': BIG,
    'intake-server/src/sample.ts': `${example.join('\n')}\n`,
  })
  update({ root: directory })
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/sample.ts'])
})

test('a line separator the parser breaks on does not shift which removed lines are code', (t) => {
  const example = [
    'export function sample(value: number) {',
    '  const doubled = value * 2',
    '  return doubled',
    '}',
  ]
  // Six U+2028 in a comment: from there on the parser counts six more lines than Git, which
  // would put the commented example's line numbers on the function above it.
  const header = `// ${'x\u2028'.repeat(6)}y\n`
  const directory = repository(t, {
    ...SPLIT_LISTED,
    'intake-server/src/big.ts': `${header}${BIG}\n/*\n${example.join('\n')}\n*/\n`,
  })
  write(directory, {
    'intake-server/src/big.ts': `${header}${BIG}`,
    'intake-server/src/sample.ts': `${example.join('\n')}\n`,
  })
  update({ root: directory })
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/sample.ts'])
})

test('a new file beside an untouched listed one cannot claim its kind', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  write(directory, {
    // The same lines as the listed file holds, which nothing removed.
    'intake-server/src/copy.ts': BIG,
    [GAP_LIST]:
      '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\nintake-server/src/big.ts unit-test\nintake-server/src/copy.ts unit-test\n',
  })
  assert.deepEqual(rules(check({ root: directory })), ['new-entry intake-server/src/copy.ts'])
})

test('code moved out of a file that was not listed does not carry a gap', (t) => {
  const directory = repository(t, {
    ...SPLIT_LISTED,
    'intake-server/src/big.test.ts': TEST_OF('./big.ts', 'first'),
    [GAP_LIST]:
      '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\n',
  })
  write(directory, {
    'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
    'intake-server/src/second.ts': SECOND,
  })
  update({ root: directory })
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/second.ts'])
})

test('a kind the checker does not know is reported, in the header or on a line', (t) => {
  const directory = repository(t, LISTED)
  write(directory, {
    [GAP_LIST]:
      '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test, smoke-test\nintake-server/src/old.ts smoke-test\nintake-server/src/old.ts unit-test\n',
  })
  assert.deepEqual(rules(check({ root: directory })), [
    'unknown-kind intake-server/src/old.ts',
    `unknown-kind ${GAP_LIST}`,
  ])
})

test('a header that leaves out a kind the checker knows is reported', (t) => {
  const directory = repository(t, LISTED)
  write(directory, { [GAP_LIST]: '# kinds:\nintake-server/src/old.ts unit-test\n' })
  const result = check({ root: directory })
  assert.deepEqual(
    rules(result),
    KINDS.map(() => `gap-list-format ${GAP_LIST}`),
  )
  assert.deepEqual(
    result.violations.map(({ message }) => message),
    KINDS.map((kind) => `the header does not name ${kind}`),
  )
})

test('the first list of a kind is written whole, because the comparison names no such kind', (t) => {
  const { [GAP_LIST]: _list, ...files } = LISTED
  const directory = repository(t, files)
  assert.deepEqual(rules(check({ root: directory })), ['no-unit-test intake-server/src/old.ts'])
  update({ root: directory })
  assert.deepEqual(check({ root: directory }).violations, [])
  assert.equal(readFileSync(join(directory, GAP_LIST), 'utf8'), listOf('intake-server/src/old.ts'))
})

test('a gap entry in the working tree counts whether or not it is committed', (t) => {
  const directory = repository(t, SPLIT_LISTED)
  write(directory, {
    'intake-server/src/big.ts': BIG_WITHOUT_SECOND,
    'intake-server/src/second.ts': SECOND,
  })
  update({ root: directory })
  git(directory, 'add', '--all')
  git(directory, 'commit', '--quiet', '--message', 'split')
  assert.deepEqual(check({ root: directory }).violations, [], 'committed, against origin/main')
})

// ----- triggers -----

const NO_REGISTER = { queryHelpers: [], transportFiles: [], entryPoints: [], testedBy: [] }
const DATABASE =
  'export function queryDatabase() {}\nexport function transaction() {}\nexport function appendEvent() {}\nexport type Db = object\n'
const QUERY =
  "import type { Pool } from 'pg'\n\nexport function load(pool: Pool) {\n  return pool.query('select 1')\n}\n"
const importing = (names, from) =>
  `import { ${names} } from '${from}'\n\nexport function run() {\n  return ${names.replace(/^type /, '')}\n}\n`

function triggers(t, files, register = NO_REGISTER, name = 'intake-server') {
  const directory = repository(t, files)
  const found = packageObligations(directory, name, { ...NO_REGISTER, ...register })
  return Object.fromEntries(found.triggers)
}

test('a file that runs SQL is marked: a repository, a query on a client, or a query helper', (t) => {
  const found = triggers(t, {
    'intake-server/src/db/database.ts': DATABASE,
    'intake-server/src/things.repository.ts': 'export const NAMES = ["a"]\n',
    'intake-server/src/load.ts': QUERY,
    'intake-server/src/helped.ts': importing('transaction', '#/db/database.ts'),
    'intake-server/src/built.ts': importing('queryDatabase', './db/database.ts'),
    'intake-server/src/listed.ts': importing('appendEvent', '#/db/database.ts'),
  })
  assert.deepEqual(found['src/things.repository.ts'], ['sql'])
  assert.deepEqual(found['src/load.ts'], ['sql'])
  assert.deepEqual(found['src/helped.ts'], ['sql'])
  assert.deepEqual(found['src/built.ts'], ['sql'])
  // A helper the register does not list is not one.
  assert.deepEqual(found['src/listed.ts'], [])
  assert.deepEqual(found['src/db/database.ts'], [])
})

test('a repository with logic owes no unit test, in the intake server only', (t) => {
  const found = (name) => {
    const files = [`${name}/src/things.repository.ts`, `${name}/src/things.service.ts`]
    const directory = repository(t, Object.fromEntries(files.map((file) => [file, QUERY])))
    const { owed, logicFiles } = packageObligations(directory, name, NO_REGISTER)
    return { logicFiles, owed: owed.map(({ file, kind }) => `${file} ${kind}`) }
  }
  assert.deepEqual(found('intake-server'), {
    logicFiles: 1,
    owed: [
      'src/things.repository.ts integration-test',
      'src/things.service.ts unit-test',
      'src/things.service.ts integration-test',
    ],
  })
  assert.deepEqual(found('contracts'), {
    logicFiles: 2,
    owed: ['src/things.repository.ts unit-test', 'src/things.service.ts unit-test'],
  })
})

test('a file exports only registers when every export of code declares one', () => {
  const register = 'export function registerA(app) {\n  app.a()\n}\n'
  const own = 'function own() {}\n'
  for (const text of [
    register,
    `${register}${own}`,
    `${register}export async function register(app) {}\n`,
    `${register}const LIMIT = 5\nexport type A = 1\nexport interface B {}\n`,
    `${register}type A = 1\nexport type { A }\n`,
    `${register}type A = 1\nexport { type A }\n`,
  ]) {
    assert.equal(exportsOnlyRegisters(text, 'routes.ts'), true, text)
  }
  for (const text of [
    own,
    `${register}export ${own}`,
    `${register}export const own = () => 1\n`,
    `${register}${own}export const alias = own\n`,
    `${register}export const LIMIT = 5\n`,
    `${register}export enum Own {}\n`,
    `${register}export class Own {}\n`,
    `${register}${own}export { own }\n`,
    `${register}${own}type A = 1\nexport { type A, own }\n`,
    `${register}${own}export default own\n`,
    `${register}${own}export default (own)\n`,
    `${register}export default () => 1\n`,
    `${register}export { own } from './own.ts'\n`,
    `${register}export * from './own.ts'\n`,
    `${register}export * as own from './own.ts'\n`,
    'export default function registerA(app) {}\n',
  ]) {
    assert.equal(exportsOnlyRegisters(text, 'routes.ts'), false, text)
  }
})

test('a file that only forwards owes what its triggers ask for, and no unit test', (t) => {
  const directory = repository(t, {
    'intake-server/src/db/database.ts': DATABASE,
    'intake-server/src/run.ts':
      "import { transaction } from '#/db/database.ts'\nexport function run(pool) {\n  return transaction(pool)\n}\n",
    'intake-server/src/start.ts':
      "import { spawn } from 'node:child_process'\nexport function start(path) {\n  return spawn(path)\n}\n",
  })
  assert.deepEqual(
    packageObligations(directory, 'intake-server', NO_REGISTER)
      .owed.filter(({ file }) => file !== 'src/db/database.ts')
      .map(({ file, kind }) => `${file} ${kind}`),
    ['src/run.ts integration-test', 'src/start.ts functional-test'],
  )
})

test('a file that only forwards owes no unit test in any package', (t) => {
  const forwarder =
    "import { readOne } from './one.ts'\nexport function read(id) {\n  return readOne(id)\n}\n"
  for (const name of ['intake-server', 'contracts']) {
    const directory = repository(t, { [`${name}/src/reads.ts`]: forwarder })
    assert.deepEqual(packageObligations(directory, name, NO_REGISTER).owed, [])
  }
})

test('a route module that exports only register functions owes its integration test alone', (t) => {
  const register = 'export function registerThings(app) {\n  app.get("/", () => 1)\n}\n'
  const kindsOwed = (file, text) =>
    packageObligations(repository(t, { [file]: text }), 'intake-server', NO_REGISTER).owed.map(
      ({ kind }) => kind,
    )
  const both = ['unit-test', 'integration-test']
  const routes = 'intake-server/src/things/routes.ts'

  assert.deepEqual(kindsOwed(routes, register), ['integration-test'])
  assert.deepEqual(kindsOwed(routes, `${register}function own(a) {\n  return a + 1\n}\n`), [
    'integration-test',
  ])
  // Named as the placement check names what a unit test may not import.
  assert.deepEqual(
    kindsOwed(routes, 'export function register(app) {\n  app.a()\n  app.b()\n}\n'),
    ['integration-test'],
  )
  // Anything else it exports, in any form, can be tested on its own.
  assert.deepEqual(
    kindsOwed(routes, `${register}function own(a) {\n  return a + 1\n}\nexport { own }\n`),
    both,
  )
  assert.deepEqual(kindsOwed(routes, `${register}export const own = (a) => a + 1\n`), both)
  assert.deepEqual(kindsOwed(routes, 'function own(a) {\n  return a + 1\n}\n'), both)
  assert.deepEqual(kindsOwed('intake-server/src/things.ts', register), ['unit-test'])
})

test('a repository that also starts a process owes that functional test too', (t) => {
  const file = 'intake-server/src/things.repository.ts'
  const directory = repository(t, { [file]: `import 'node:child_process'\n${QUERY}` })
  assert.deepEqual(
    packageObligations(directory, 'intake-server', NO_REGISTER).owed.map(({ kind }) => kind),
    ['integration-test', 'functional-test'],
  )
})

test('a repository may still have a unit test, and a tested-by entry for one is refused', (t) => {
  const file = 'intake-server/src/things.repository.ts'
  const beside = 'intake-server/src/things.repository.test.ts'
  const directory = repository(t, { [file]: QUERY, [beside]: "import './things.repository.ts'\n" })
  const problems = (testedBy) =>
    packageObligations(directory, 'intake-server', { ...NO_REGISTER, testedBy }).problems.map(
      ({ rule, message }) => `${rule}: ${message}`,
    )
  assert.deepEqual(problems([]), [])
  assert.deepEqual(problems([{ file, kind: 'unit-test', test: beside }]), [
    'tested-by: a tested-by entry for a file that does not owe unit-test. Remove it',
  ])
})

test('a helper the register lists marks the files that import it', (t) => {
  const found = triggers(
    t,
    {
      'intake-server/src/db/database.ts': DATABASE,
      'intake-server/src/listed.ts': importing('appendEvent', '#/db/database.ts'),
      'intake-server/src/elsewhere.ts': 'export function appendEvent() {}\n',
      'intake-server/src/other.ts': importing('appendEvent', './elsewhere.ts'),
    },
    { queryHelpers: ['appendEvent'] },
  )
  assert.deepEqual(found['src/listed.ts'], ['sql'])
  // The same name from outside the database directory is another function.
  assert.deepEqual(found['src/other.ts'], [])
})

test('a type-only import, and the word query that is not a call on a client, mark nothing', (t) => {
  const found = triggers(t, {
    'intake-server/src/db/database.ts': DATABASE,
    'intake-server/src/driver.ts':
      "import type { Pool } from 'pg'\n\nexport function size(pool: Pool) {\n  return pool.totalCount\n}\n",
    'intake-server/src/typed.ts':
      "import { type Db } from '#/db/database.ts'\n\nexport function same(db: Db) {\n  return db\n}\n",
    'intake-server/src/named.ts':
      'declare function query(text: string): string\n\nexport function build(text: string) {\n  const query2 = { query: text }\n  return query(query2.query)\n}\n',
    'intake-server/src/flow-types.ts':
      "import type { DBOS } from '@dbos-inc/dbos-sdk'\n\nexport function same(value: DBOS) {\n  return value\n}\n",
    'intake-server/src/spawn-types.ts':
      "import type { ChildProcess } from 'node:child_process'\n\nexport function same(value: ChildProcess) {\n  return value\n}\n",
  })
  for (const file of ['driver', 'typed', 'named', 'flow-types', 'spawn-types']) {
    assert.deepEqual(found[`src/${file}.ts`], [], file)
  }
})

test('route modules, workflow files and files that start a process are marked', (t) => {
  const found = triggers(t, {
    'intake-server/src/things/routes.ts': 'export const routes = []\n',
    'intake-server/src/things/credential-routes.ts': 'export const routes = []\n',
    'intake-server/src/things/subroutes.ts': 'export const routes = []\n',
    'intake-server/src/flow.ts': importing('DBOS', '@dbos-inc/dbos-sdk'),
    'intake-server/src/spawn.ts': importing('spawn', 'node:child_process'),
    'intake-server/src/thread.ts': importing('Worker', 'worker_threads'),
    'intake-server/src/both.ts': `import { spawn } from 'node:child_process'\n${QUERY}`,
    'intake-server/src/late.ts':
      "export async function run() {\n  const { spawn } = await import('node:child_process')\n  return spawn\n}\n",
    'intake-server/src/quoted.ts': "export const SOURCE = `require('node:worker_threads')`\n",
  })
  assert.deepEqual(found['src/late.ts'], ['process'])
  // A module named inside a string is not loaded.
  assert.deepEqual(found['src/quoted.ts'], [])
  assert.deepEqual(found['src/things/routes.ts'], ['route'])
  assert.deepEqual(found['src/things/credential-routes.ts'], ['route'])
  assert.deepEqual(found['src/things/subroutes.ts'], [])
  assert.deepEqual(found['src/flow.ts'], ['workflow'])
  assert.deepEqual(found['src/spawn.ts'], ['process'])
  assert.deepEqual(found['src/thread.ts'], ['process'])
  assert.deepEqual(found['src/both.ts'], ['sql', 'process'])
})

test('the triggers are the intake server’s; contracts’ transport files are the register’s', (t) => {
  const files = {
    'contracts/src/client-runtime.ts': QUERY,
    'contracts/src/spawn.ts': importing('spawn', 'node:child_process'),
  }
  assert.deepEqual(triggers(t, files, NO_REGISTER, 'contracts'), {
    'src/client-runtime.ts': [],
    'src/spawn.ts': [],
  })
  const listed = { transportFiles: ['contracts/src/client-runtime.ts'] }
  assert.deepEqual(triggers(t, files, listed, 'contracts')['src/client-runtime.ts'], ['transport'])
})

// ----- integration and functional obligations -----

const NEW_KINDS =
  '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\n'
const REGISTER_FILE = 'tooling/test-obligations/register.json'
const registerOf = (register) => `${JSON.stringify({ ...NO_REGISTER, ...register }, null, 2)}\n`
const TEST_STARTING = (path) =>
  `import { test } from 'vitest'\n\ntest('starts it', () => {\n  return new URL('${path}', import.meta.url)\n})\n`
const SPAWN = importing('spawn', 'node:child_process')

function owed(t, files, register = NO_REGISTER, name = 'intake-server') {
  const directory = repository(t, files)
  const found = packageObligations(directory, name, { ...NO_REGISTER, ...register })
  const byKey = Object.fromEntries(
    found.owed.map((entry) => [`${entry.file} ${entry.kind}`, entry]),
  )
  return {
    byKey,
    problems: found.problems.map(({ rule, file, message }) => `${rule} ${file}: ${message}`),
  }
}

test('an integration test beside the file that reaches it meets the obligation; a unit test does not', (t) => {
  const { byKey } = owed(t, {
    'intake-server/src/load.ts': QUERY,
    'intake-server/src/load.integration.test.ts': TEST_OF('./load.ts', 'load'),
    'intake-server/src/load.test.ts': TEST_OF('./load.ts', 'load'),
    'intake-server/src/alone.repository.ts': QUERY,
    'intake-server/src/alone.repository.test.ts': TEST_OF('./alone.repository.ts', 'load'),
    'intake-server/src/shy.repository.ts': QUERY,
    'intake-server/src/shy.repository.integration.test.ts': TEST_OF('./load.ts', 'load'),
  })
  assert.equal(byKey['src/load.ts integration-test'].met, true)
  assert.equal(byKey['src/load.ts unit-test'].met, true)
  assert.equal(
    byKey['src/alone.repository.ts integration-test'].why,
    'no integration test beside it',
  )
  assert.equal(
    byKey['src/shy.repository.ts integration-test'].why,
    'shy.repository.integration.test.ts does not reach it',
  )
})

test('a functional test reaches a file it imports, or one whose path it or its support names', (t) => {
  const { byKey } = owed(t, {
    'intake-server/src/spawn.ts': SPAWN,
    'intake-server/src/spawn.functional.test.ts': TEST_STARTING('./spawn.ts'),
    'intake-server/src/far.ts': SPAWN,
    'intake-server/src/far.functional.serial.test.ts':
      "import { test } from 'vitest'\nimport { start } from '#test/support/start.ts'\n\ntest('starts it', () => start())\n",
    'intake-server/tests/support/start.ts': "export function start() {\n  return 'src/far.ts'\n}\n",
    'intake-server/src/unnamed.ts': SPAWN,
    'intake-server/src/unnamed.functional.test.ts': TEST_STARTING('./other/unnamed.ts'),
    // An integration test that only names a path does not start it.
    'intake-server/src/load.ts': QUERY,
    'intake-server/src/load.integration.test.ts': TEST_STARTING('./load.ts'),
  })
  assert.equal(byKey['src/spawn.ts functional-test'].met, true)
  assert.equal(byKey['src/far.ts functional-test'].met, true)
  assert.equal(
    byKey['src/unnamed.ts functional-test'].why,
    'unnamed.functional.test.ts does not reach it',
  )
  assert.equal(byKey['src/load.ts integration-test'].met, false)
})

test('a tested-by entry is accepted for a repository reached only through an assembled-app test', (t) => {
  const files = {
    'intake-server/src/things.repository.ts': QUERY,
    'intake-server/src/app.ts':
      "import { load } from './things.repository.ts'\n\nexport function app() {\n  return load\n}\n",
    'intake-server/tests/app/app.integration.test.ts': TEST_OF('#/app.ts', 'app'),
    'intake-server/src/money.test.ts': TEST_OF('./things.repository.ts', 'load'),
    'intake-server/tests/app/elsewhere.integration.test.ts': TEST_STARTING('./nothing.ts'),
  }
  const link = (test, kind = 'integration-test') => ({
    testedBy: [
      { file: 'intake-server/src/things.repository.ts', kind, test: `intake-server/${test}` },
    ],
  })
  const accepted = owed(t, files, link('tests/app/app.integration.test.ts'))
  assert.equal(accepted.byKey['src/things.repository.ts integration-test'].met, true)
  assert.deepEqual(accepted.problems, [])

  const wrongKind = owed(t, files, link('src/money.test.ts'))
  assert.equal(wrongKind.byKey['src/things.repository.ts integration-test'].met, false)
  assert.deepEqual(wrongKind.problems, [
    'tested-by intake-server/src/things.repository.ts: a tested-by entry for integration-test: intake-server/src/money.test.ts is not an integration test',
  ])
  assert.match(
    owed(t, files, link('tests/app/elsewhere.integration.test.ts')).problems[0],
    /elsewhere\.integration\.test\.ts does not reach it$/,
  )
  assert.match(
    owed(t, files, link('tests/app/gone.integration.test.ts')).problems[0],
    /gone\.integration\.test\.ts is not a test file that exists$/,
  )
  assert.match(
    owed(t, files, link('tests/app/app.integration.test.ts', 'functional-test')).problems[0],
    /a tested-by entry for a file that does not owe functional-test\. Remove it$/,
  )
  assert.match(
    owed(t, files, link('tests/app/app.integration.test.ts', 'smoke-test')).problems[0],
    /smoke-test is not a kind\. Remove it$/,
  )
})

test('a unit tested-by entry meets a logic file tested from another unit test', (t) => {
  const files = {
    'intake-server/src/part.ts': LOGIC,
    'intake-server/src/whole.ts':
      "import { add } from './part.ts'\n\nexport function sum() {\n  return add(1, 2)\n}\n",
    'intake-server/src/whole.test.ts': TEST_OF('./whole.ts', 'sum'),
    'intake-server/src/whole.policy.test.ts': TEST_OF('./whole.ts', 'sum'),
  }
  const link = (test) => ({
    testedBy: [
      { file: 'intake-server/src/part.ts', kind: 'unit-test', test: `intake-server/${test}` },
    ],
  })
  assert.equal(owed(t, files).byKey['src/part.ts unit-test'].met, false)
  assert.equal(owed(t, files, link('src/whole.test.ts')).byKey['src/part.ts unit-test'].met, true)
  assert.match(owed(t, files, link('src/whole.policy.test.ts')).problems[0], /is not a unit test$/)
})

test('contracts’ transport file is reached by a loopback test through the generated client', (t) => {
  const files = {
    'contracts/src/client-runtime.ts': LOGIC,
    'contracts/src/client-runtime.test.ts': TEST_OF('./client-runtime.ts'),
    'contracts/src/generated/client.ts': "export { add } from '../client-runtime.ts'\n",
    'contracts/src/loopback.integration.test.ts': TEST_OF('./generated/client.ts'),
  }
  const listed = { transportFiles: ['contracts/src/client-runtime.ts'] }
  const unmet = owed(t, files, listed, 'contracts')
  assert.equal(unmet.byKey['src/client-runtime.ts integration-test'].met, false)
  const linked = owed(
    t,
    files,
    {
      ...listed,
      testedBy: [
        {
          file: 'contracts/src/client-runtime.ts',
          kind: 'integration-test',
          test: 'contracts/src/loopback.integration.test.ts',
        },
      ],
    },
    'contracts',
  )
  assert.equal(linked.byKey['src/client-runtime.ts integration-test'].met, true)
  assert.deepEqual(linked.problems, [])
})

test('an entry point owes only the test its entry names, whatever else it imports', (t) => {
  const files = {
    'intake-server/src/worker-main.ts': `import { DBOS } from '@dbos-inc/dbos-sdk'\nimport { spawn } from 'node:child_process'\n${QUERY}\nexport const used = [DBOS, spawn]\n`,
    'intake-server/tests/agents/worker.functional.test.ts': TEST_STARTING(
      '../../src/worker-main.ts',
    ),
    'intake-server/src/worker-main.test.ts': TEST_OF('./worker-main.ts', 'load'),
  }
  const entry = (test, file = 'intake-server/src/worker-main.ts') => ({
    entryPoints: [{ file, test: test.includes('/src/') ? test : `intake-server/${test}` }],
  })
  const plain = owed(t, files)
  assert.deepEqual(Object.keys(plain.byKey).sort(), [
    'src/worker-main.ts functional-test',
    'src/worker-main.ts integration-test',
    'src/worker-main.ts unit-test',
  ])
  const started = owed(t, files, entry('tests/agents/worker.functional.test.ts'))
  assert.deepEqual(started.byKey, {})
  assert.deepEqual(started.problems, [])

  assert.deepEqual(owed(t, files, entry('src/worker-main.test.ts')).problems, [
    'entry-point intake-server/src/worker-main.ts: an entry point names the functional test that starts it: intake-server/src/worker-main.test.ts is not a functional test',
  ])
  assert.deepEqual(
    owed(
      t,
      files,
      entry('tests/agents/worker.functional.test.ts', 'intake-server/src/gone-main.ts'),
    ).problems,
    [
      'entry-point intake-server/src/gone-main.ts: listed as an entry point, and is not a source file',
    ],
  )
  assert.match(
    owed(t, files, entry('contracts/src/x.integration.test.ts')).problems[0],
    /is not a test of intake-server$/,
  )
})

test('only a main file that a functional test starts by path is an entry point', (t) => {
  const files = {
    'intake-server/src/worker-main.ts': SPAWN,
    'intake-server/src/helper.ts': SPAWN,
    'intake-server/src/importing.functional.test.ts': TEST_OF('./worker-main.ts', 'run'),
    'intake-server/src/starting.functional.test.ts': TEST_STARTING('./helper.ts'),
    'intake-server/src/assembled.integration.test.ts': TEST_STARTING('./worker-main.ts'),
  }
  const entry = (file, test) => ({
    entryPoints: [{ file: `intake-server/src/${file}`, test: `intake-server/src/${test}` }],
  })
  // An ordinary module keeps its obligations, whatever test is named.
  const ordinary = owed(t, files, entry('helper.ts', 'starting.functional.test.ts'))
  assert.deepEqual(ordinary.problems, [
    'entry-point intake-server/src/helper.ts: an entry point is a main.ts or *-main.ts file',
  ])
  assert.equal(ordinary.byKey['src/helper.ts functional-test'].met, false)
  assert.match(
    owed(t, files, entry('worker-main.ts', 'importing.functional.test.ts')).problems[0],
    /importing\.functional\.test\.ts does not name its path$/,
  )
  assert.match(
    owed(t, files, entry('worker-main.ts', 'assembled.integration.test.ts')).problems[0],
    /assembled\.integration\.test\.ts is not a functional test$/,
  )
})

test('a reference to a module is not a path that starts it', (t) => {
  const reference = (line) => `import { test } from 'vitest'\n\n${line}\n\ntest('runs', () => {})\n`
  const files = {
    'intake-server/src/worker-main.ts': SPAWN,
    'intake-server/src/typed.functional.test.ts': reference(
      "type Main = typeof import('./worker-main.ts')",
    ),
    'intake-server/src/wrapped.functional.test.ts': reference(
      "export const late = () => import(('./worker-main.ts'))",
    ),
    'intake-server/src/required.functional.test.ts': reference(
      "import main = require('./worker-main.ts')",
    ),
  }
  for (const test of ['typed', 'wrapped', 'required']) {
    const entry = {
      entryPoints: [
        {
          file: 'intake-server/src/worker-main.ts',
          test: `intake-server/src/${test}.functional.test.ts`,
        },
      ],
    }
    assert.match(
      owed(t, files, entry).problems[0] ?? '',
      /does not (?:name its path|reach it)$/,
      test,
    )
  }
})

test('a test that no project of its package runs proves nothing', (t) => {
  const files = {
    'media-decoder/src/decoder-main.ts': LOGIC,
    'media-decoder/src/decoder-main.functional.serial.test.ts': TEST_STARTING('./decoder-main.ts'),
    'media-decoder/src/decoder-main.functional.test.ts': TEST_STARTING('./decoder-main.ts'),
  }
  const entry = (test) => ({
    entryPoints: [{ file: 'media-decoder/src/decoder-main.ts', test: `media-decoder/src/${test}` }],
  })
  // The media decoder has no serial project, so nothing collects the first file.
  assert.match(
    owed(t, files, entry('decoder-main.functional.serial.test.ts'), 'media-decoder').problems[0],
    /decoder-main\.functional\.serial\.test\.ts is not a functional test$/,
  )
  assert.deepEqual(
    owed(t, files, entry('decoder-main.functional.test.ts'), 'media-decoder').problems,
    [],
  )
})

// ----- the register -----

test('a register that is malformed, unsorted or repeats an item says so', () => {
  assert.deepEqual(parseRegister(registerOf({})).errors, [])
  assert.match(parseRegister('{').errors[0], /^not JSON: /)
  assert.deepEqual(parseRegister('[]').errors, ['not an object'])
  const broken = parseRegister(
    JSON.stringify({
      queryHelpers: ['b', 'a', 'a', 3],
      transportFiles: 'contracts/src/client-runtime.ts',
      entryPoints: [{ file: 'a.ts' }, { file: 'a.ts', test: 'a.test.ts', why: 'no' }],
      owners: [],
    }),
  )
  assert.deepEqual(broken.errors, [
    'owners is not a list the checker knows',
    'queryHelpers[1] is not sorted',
    'queryHelpers[2] repeats a',
    'queryHelpers[3] is not a string',
    'transportFiles is not a list',
    'entryPoints[0] is not { file, test }',
    'entryPoints[1] is not { file, test }',
  ])
  // A list with a fault is not read in part.
  assert.deepEqual(broken.queryHelpers, [])
})

test('the check reports the register’s faults, a missing integration test and a missing functional one', (t) => {
  const directory = repository(t, {
    'intake-server/src/things/routes.ts': 'export const routes = ["a"]\n',
    'intake-server/src/spawn.ts': SPAWN,
    'intake-server/src/spawn.test.ts': TEST_OF('./spawn.ts', 'run'),
    [GAP_LIST]: NEW_KINDS,
    [REGISTER_FILE]: '{ "owners": [] }\n',
  })
  const result = check({ root: directory })
  assert.deepEqual(rules(result), [
    'no-functional-test intake-server/src/spawn.ts',
    'no-integration-test intake-server/src/things/routes.ts',
    `register-format ${REGISTER_FILE}`,
  ])
  assert.match(
    result.violations[1].message,
    /^no integration test beside it\. Add routes\.integration\.test\.ts beside it, or a tested-by entry in tooling\/test-obligations\/register\.json naming the integration test that reaches it$/,
  )
  assert.match(result.violations[0].message, /Add spawn\.functional\.test\.ts beside it/)
})

test('a register entry given twice, or naming a file of no package, is reported', (t) => {
  const link = (test) => ({
    file: 'intake-server/src/things.repository.ts',
    kind: 'integration-test',
    test: `intake-server/src/${test}`,
  })
  const entry = (test) => ({
    file: 'intake-server/src/worker-main.ts',
    test: `intake-server/src/${test}`,
  })
  const directory = repository(t, {
    'intake-server/src/things.repository.ts': 'export const NAMES = ["a"]\n',
    'intake-server/src/a.integration.test.ts': TEST_OF('./things.repository.ts', 'NAMES'),
    'intake-server/src/b.integration.test.ts': TEST_OF('./things.repository.ts', 'NAMES'),
    'intake-server/src/worker-main.ts': 'export const NAMES = ["a"]\n',
    'intake-server/src/a.functional.test.ts': TEST_STARTING('./worker-main.ts'),
    'intake-server/src/b.functional.test.ts': TEST_STARTING('./worker-main.ts'),
    [GAP_LIST]: NEW_KINDS,
    [REGISTER_FILE]: registerOf({
      transportFiles: ['contracts/src/gone.ts', 'intake-server/src/things.repository.ts'],
      entryPoints: [
        { file: 'backend/main.py', test: 'backend/tests/test_main.py' },
        entry('a.functional.test.ts'),
        entry('b.functional.test.ts'),
      ],
      testedBy: [
        { file: 'docs/guide.ts', kind: 'unit-test', test: 'docs/guide.test.ts' },
        link('a.integration.test.ts'),
        link('b.integration.test.ts'),
      ],
    }),
  })
  assert.deepEqual(rules(check({ root: directory })), [
    'entry-point backend/main.py',
    'entry-point intake-server/src/worker-main.ts',
    'register-format contracts/src/gone.ts',
    'register-format intake-server/src/things.repository.ts',
    'tested-by docs/guide.ts',
    'tested-by intake-server/src/things.repository.ts',
  ])
})

test('an obligation on the gap list and in the tested-by list is reported', (t) => {
  const directory = repository(t, {
    'intake-server/src/things.repository.ts': QUERY,
    'intake-server/src/things.repository.test.ts': TEST_OF('./things.repository.ts', 'load'),
    'intake-server/tests/app/app.integration.test.ts': TEST_STARTING('./nothing.ts'),
    [GAP_LIST]: `${NEW_KINDS}intake-server/src/things.repository.ts integration-test\n`,
    [REGISTER_FILE]: registerOf({
      testedBy: [
        {
          file: 'intake-server/src/things.repository.ts',
          kind: 'integration-test',
          test: 'intake-server/tests/app/app.integration.test.ts',
        },
      ],
    }),
  })
  assert.deepEqual(rules(check({ root: directory })), [
    'gap-and-tested-by intake-server/src/things.repository.ts',
    'tested-by intake-server/src/things.repository.ts',
  ])
})

// ----- a listed file that grows -----

const LISTED_REPOSITORY = {
  'intake-server/src/things.repository.ts': QUERY,
  'intake-server/src/things.repository.test.ts': TEST_OF('./things.repository.ts', 'load'),
  'intake-server/src/spare.ts': `${LOGIC}\nexport function many() {\n${numbered(12, 'spare')}}\n`,
  'intake-server/src/spare.test.ts': TEST_OF('./spare.ts'),
  [GAP_LIST]: `${NEW_KINDS}intake-server/src/things.repository.ts integration-test\n`,
}

function numbered(count, name) {
  return Array.from({ length: count }, (_, index) => `  ${name}(${index})\n`).join('')
}

const grown = (body) => `${QUERY}\nexport function more(step: (n: number) => void) {\n${body}}\n`

test('ten written lines in a file listed for an integration test are reported, and nine are not', (t) => {
  const directory = repository(t, LISTED_REPOSITORY)
  const file = 'intake-server/src/things.repository.ts'
  // The function's first and last lines are written too.
  write(directory, { [file]: grown(numbered(7, 'step')) })
  assert.deepEqual(rules(check({ root: directory })), [])
  write(directory, { [file]: grown(numbered(8, 'step')) })
  const result = check({ root: directory })
  assert.deepEqual(rules(result), [`listed-file-grew ${file}`])
  assert.match(
    result.violations[0].message,
    /^this change writes 10 lines in a file listed for integration-test\. Add things\.repository\.integration\.test\.ts beside it and remove the entry$/,
  )
  // Comments and blank lines are not code.
  write(directory, {
    [file]: grown(`${numbered(7, 'step')}\n  // a note\n  /* and\n     another */\n`),
  })
  assert.deepEqual(rules(check({ root: directory })), [])
  // With the test, the entry is stale and goes.
  write(directory, {
    [file]: grown(numbered(8, 'step')),
    'intake-server/src/things.repository.integration.test.ts': TEST_OF(
      './things.repository.ts',
      'load',
    ),
  })
  assert.deepEqual(rules(check({ root: directory })), [`stale-entry ${file}`])
})

test('comments added to the lines of a listed file write nothing', (t) => {
  const file = 'intake-server/src/things.repository.ts'
  const directory = repository(t, { ...LISTED_REPOSITORY, [file]: grown(numbered(12, 'step')) })
  const commented = grown(numbered(12, 'step')).replaceAll(')\n', ') // checked\n')
  write(directory, { [file]: commented })
  assert.deepEqual(rules(check({ root: directory })), [])
})

test('ten lines taken out of a comment in a listed file are written', (t) => {
  const file = 'intake-server/src/things.repository.ts'
  const body = numbered(8, 'step')
  const directory = repository(t, {
    ...LISTED_REPOSITORY,
    'intake-server/src/spare.ts': `${LOGIC}\n/*\nexport function more(step: (n: number) => void) {\n${body}}\n*/\n`,
  })
  write(directory, { [file]: grown(body), 'intake-server/src/spare.ts': LOGIC })
  assert.deepEqual(rules(check({ root: directory })), [`listed-file-grew ${file}`])
})

test('lines moved into a listed file are not written, and a kind’s first list is not held to the rule', (t) => {
  const directory = repository(t, LISTED_REPOSITORY)
  const file = 'intake-server/src/things.repository.ts'
  write(directory, {
    [file]: `${QUERY}\nexport function many() {\n${numbered(12, 'spare')}}\n`,
    'intake-server/src/spare.ts': LOGIC,
  })
  assert.deepEqual(rules(check({ root: directory })), [])

  const first = repository(t, {
    ...LISTED_REPOSITORY,
    [GAP_LIST]: '# kinds: unit-test\n',
  })
  write(first, {
    [file]: grown(numbered(20, 'step')),
    [GAP_LIST]: `${NEW_KINDS}${file} integration-test\n`,
  })
  assert.deepEqual(rules(check({ root: first })), [])
})

// ----- written lines -----

test('written lines are the added ones that are not moved, numbered as the new file has them', (t) => {
  const directory = repository(t, {
    'frontend/src/one.ts': 'const a = 1\nconst b = 2\nconst c = 3\n',
    'frontend/src/source.ts': `export function many() {\n${numbered(4, 'spare')}}\n`,
  })
  write(directory, {
    'frontend/src/one.ts': 'const a = 1\nconst inserted = 0\nconst b = 2\nconst c = 4\n',
    'frontend/src/fresh.ts': `function wrapped() {\n  if (true) {\n  ${numbered(4, 'spare').replaceAll('\n  ', '\n    ').trimEnd()}\n  }\n}\n`,
    'frontend/src/source.ts': 'export function many() {\n}\n',
    'frontend/src/copy.ts': 'const a = 1\nconst b = 2\nconst c = 3\n',
  })
  git(directory, 'add', '--all')
  const written = writtenLines(directory, 'HEAD', ['frontend'])
  assert.deepEqual(written.get('frontend/src/one.ts'), { lines: [2, 4], isNew: false })
  // The four moved lines went into a deeper scope; the three around them are written.
  assert.deepEqual(written.get('frontend/src/fresh.ts'), { lines: [1, 2, 7, 8], isNew: true })
  // Copied code is written code.
  assert.deepEqual(written.get('frontend/src/copy.ts'), { lines: [1, 2, 3], isNew: true })
  assert.equal(written.has('frontend/src/source.ts'), false)
})

test('a rename with no edit writes nothing, and one removed line exempts no added line', (t) => {
  const directory = repository(t, {
    'frontend/src/old.ts': `export function many() {\n${numbered(4, 'spare')}}\n`,
    'frontend/src/one.ts': 'export function one() {\n  return 1\n}\n',
    'frontend/src/two.ts': 'export function two() {\n  return null\n}\n',
  })
  renameSync(join(directory, 'frontend/src/old.ts'), join(directory, 'frontend/src/new.ts'))
  write(directory, {
    'frontend/src/one.ts': `export function one() {\n${'  return null\n'.repeat(10)}  return 1\n}\n`,
    'frontend/src/two.ts': 'export function two() {\n}\n',
  })
  git(directory, 'add', '--all')
  const written = writtenLines(directory, 'HEAD', ['frontend'])
  assert.equal(written.has('frontend/src/new.ts'), false)
  assert.equal(written.get('frontend/src/one.ts').lines.length, 10)
})

test('a renamed file of one line writes nothing, and a copy that sorts before it counts in full', (t) => {
  const directory = repository(t, {
    'frontend/src/short.ts': "export const NAME = 'short'\n",
    'frontend/src/old.ts': steps('renamed', 4),
  })
  renameSync(
    join(directory, 'frontend/src/short.ts'),
    join(directory, 'frontend/src/moved-short.ts'),
  )
  renameSync(join(directory, 'frontend/src/old.ts'), join(directory, 'frontend/src/renamed.ts'))
  write(directory, { 'frontend/src/copy.ts': steps('renamed', 4) })
  git(directory, 'add', '--all')
  const written = writtenLines(directory, 'HEAD', ['frontend'])
  const counts = Object.fromEntries([...written].map(([file, { lines }]) => [file, lines.length]))
  // Git pairs the deleted file with one of the two identical new ones; the other is all written.
  assert.equal(counts['frontend/src/moved-short.ts'], undefined)
  assert.deepEqual(Object.values(counts), [6])
})

test('a renamed source file keeps its identity, and code from a test or support file is new', (t) => {
  const directory = repository(t, {
    'frontend/src/old.ts': steps('kept', 8),
    'frontend/src/case.test.ts': steps('checked', 8),
    'intake-server/tests/support/owned.ts': steps('owned', 8),
  })
  mkdirSync(join(directory, 'test-kit/src'), { recursive: true })
  renameSync(join(directory, 'frontend/src/old.ts'), join(directory, 'frontend/src/renamed.ts'))
  renameSync(join(directory, 'frontend/src/case.test.ts'), join(directory, 'frontend/src/case.ts'))
  renameSync(
    join(directory, 'intake-server/tests/support/owned.ts'),
    join(directory, 'test-kit/src/owned.ts'),
  )
  const edited = steps('kept', 8).replace('  kept(3)\n', '  kept(30)\n  kept(31)\n')
  write(directory, { 'frontend/src/renamed.ts': edited })
  git(directory, 'add', '--all')
  const written = writtenLines(directory, 'HEAD', ['frontend', 'intake-server', 'test-kit'])
  assert.deepEqual(written.get('frontend/src/renamed.ts'), { lines: [5, 6], isNew: false })
  const whole = Array.from({ length: 10 }, (_, index) => index + 1)
  assert.deepEqual(written.get('frontend/src/case.ts'), { lines: whole, isNew: true })
  assert.deepEqual(written.get('test-kit/src/owned.ts'), { lines: whole, isNew: true })
})

test('a space taken out between JSX children on one line is a written line', (t) => {
  const view = (after, between) =>
    `export function View() {\n  return (\n    <p>Hello${after}<b>big</b>${between}<b>world</b></p>\n  )\n}\n`
  for (const [before, now] of [
    [view(' ', ''), view('', '')],
    [view('', ' '), view('', '')],
  ]) {
    const directory = repository(t, { 'frontend/src/a.tsx': before })
    write(directory, { 'frontend/src/a.tsx': now })
    const written = writtenLines(directory, 'HEAD', ['frontend'])
    assert.deepEqual(written.get('frontend/src/a.tsx'), { lines: [3], isNew: false })
  }
})

test('a comment between tokens, or alone among JSX children, writes nothing', (t) => {
  const view = (argument, child) =>
    `export function View() {\n  load(${argument})\n  return (\n    <div>\n${child}      <p>text</p>\n    </div>\n  )\n}\n`
  const directory = repository(t, {
    'frontend/src/a.tsx': view('null', ''),
    'frontend/src/b.tsx': view('/* optional */ null', '      {/* why */}\n'),
  })
  write(directory, {
    'frontend/src/a.tsx': view('/* optional */ null', '      {/* why */}\n'),
    'frontend/src/b.tsx': view('null', ''),
  })
  assert.deepEqual([...writtenLines(directory, 'HEAD', ['frontend'])], [])
})

// The rule the cases above share: only a change to code is written. Comments, blank lines and
// imports may come, go and change anywhere, and a file may be renamed, and nothing is written.
test('seeded: edits to comments, blank lines and imports write nothing, renamed or not', (t) => {
  const SEED = 20261217
  let state = SEED
  const random = (below) => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state % below
  }
  const NOISE = [
    (line) => `${line} // note ${random(100)}`,
    (line) => `${line}\n`,
    (line) => `  // above ${random(100)}\n${line}`,
    (line) => `  /* block\n     ${random(100)} */\n${line}`,
    (line) => `/** doc ${random(100)} */\n${line}`,
    (line) => line.replace('(', '(/* inline */ '),
    (line) => line,
  ]
  const noisy = (text) =>
    `import { a${random(9)} } from './dep.ts'\n${text
      .trimEnd()
      .split('\n')
      .map((line) => NOISE[random(NOISE.length)](line))
      .join('\n')}\n`
  const names = Array.from({ length: 12 }, (_, index) => `file${index}`)
  const base = Object.fromEntries(
    names.map((name) => [`frontend/src/${name}.ts`, noisy(steps(name, 3 + random(6)))]),
  )
  const directory = repository(t, base)
  const changed = {}
  for (const name of names) {
    const isRenamed = random(2) === 0
    if (isRenamed) {
      rmSync(join(directory, `frontend/src/${name}.ts`))
    }
    changed[`frontend/src/${name}${isRenamed ? '-renamed' : ''}.ts`] = noisy(
      steps(name, 0).replace('}\n', ''),
    )
  }
  // Each file keeps its own code: the same function, with fresh comments around it.
  for (const [path, text] of Object.entries(changed)) {
    const name = /file\d+/.exec(path)[0]
    const code = base[`frontend/src/${name}.ts`]
      .split('\n')
      .filter((line) => line.startsWith(`  ${name}(`))
    changed[path] = noisy(
      `export function ${name}() {\n${code.map((line) => line.replace(/ \/\/.*$/, '')).join('\n')}\n}\n`,
    )
  }
  write(directory, changed)
  git(directory, 'add', '--all')
  const written = [...writtenLines(directory, 'HEAD', ['frontend'])].filter(
    ([, { lines }]) => lines.length > 0,
  )
  assert.deepEqual(written, [], `seed ${SEED}: ${JSON.stringify(written)}`)
})

test('code uncommented in place is written, with or without a rename', (t) => {
  const body = numbered(12, 'draft')
  const commented = `export const READY = 1\n/*\nexport function draft() {\n${body}}\n*/\n`
  const live = `export const READY = 1\nexport function draft() {\n${body}}\n`
  const directory = repository(t, {
    'frontend/src/one.ts': commented,
    'frontend/src/two.ts': commented,
  })
  renameSync(join(directory, 'frontend/src/two.ts'), join(directory, 'frontend/src/three.ts'))
  write(directory, { 'frontend/src/one.ts': live, 'frontend/src/three.ts': live })
  git(directory, 'add', '--all')
  const written = writtenLines(directory, 'HEAD', ['frontend'])
  assert.equal(written.get('frontend/src/one.ts').lines.length, 14)
  assert.deepEqual(written.get('frontend/src/three.ts'), {
    lines: written.get('frontend/src/one.ts').lines,
    isNew: false,
  })
})

test('code taken out of a comment is written, and a comment is neither written nor moved', (t) => {
  const body = numbered(4, 'step')
  const directory = repository(t, {
    'frontend/src/one.ts': 'export function one() {\n  return 1\n}\n',
    'frontend/src/drafts.ts': `/*\n${body}*/\nexport const DRAFTS = 1\n`,
  })
  write(directory, {
    'frontend/src/one.ts': `export function one() {\n${body}  return 1\n}\n`,
    'frontend/src/drafts.ts': 'export const DRAFTS = 1\n',
    'frontend/src/notes.ts': `// a note\n/*\n${body}*/\nexport const NOTES = 1\n`,
  })
  const written = writtenLines(directory, 'HEAD', ['frontend'])
  assert.deepEqual(written.get('frontend/src/one.ts'), { lines: [2, 3, 4, 5], isNew: false })
  assert.deepEqual(written.get('frontend/src/notes.ts'), { lines: [8], isNew: true })
})

// ----- the written-lines rule -----

const span = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)
// Each function's lines are its own, so one is never taken for a move of another.
const steps = (name, count) => `export function ${name}() {\n${numbered(count, name)}}\n`

/** An lcov report: for each file, the lines that ran and the lines that did not. */
function lcovOf(files) {
  return Object.entries(files)
    .map(([file, { hit = [], missed = [] }]) =>
      [
        `SF:${file}`,
        ...hit.map((line) => `DA:${line},1`),
        ...missed.map((line) => `DA:${line},0`),
        'end_of_record\n',
      ].join('\n'),
    )
    .join('')
}

const unitReport = (suite, files) => ({ [`coverage/${suite}/unit/lcov.info`]: lcovOf(files) })

function ruled(directory, options = {}) {
  const result = writtenLinesResult({
    root: directory,
    coverage: join(directory, 'coverage'),
    ...options,
  })
  return { ...result, rules: rules(result) }
}

// LOGIC is three lines, so the appended function starts on line 5 and its steps on line 6.
const GROWN = (count) => `${LOGIC}\n${steps('more', count)}`

test('ten written lines of which seven run are 70 percent, and the three are named', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  write(directory, {
    'frontend/src/a.ts': GROWN(10),
    // Line 2 is not written, so its record does not count.
    ...unitReport('frontend', { 'src/a.ts': { hit: span(6, 12), missed: [2, ...span(13, 15)] } }),
  })
  const result = ruled(directory)
  assert.deepEqual([result.lines, result.covered], [10, 7])
  assert.deepEqual(result.rules, ['written-lines (pull request)'])
  assert.equal(
    result.violations[0].message,
    'unit tests run 7 of the 10 lines this change writes (70.0%); the rule is 80%. Not run: frontend/src/a.ts 13-15',
  )
  assert.deepEqual(result.files, [
    { file: 'frontend/src/a.ts', isNew: false, lines: 10, covered: 7, uncovered: [13, 14, 15] },
  ])
})

test('a change over two packages is judged once: 7 of 10 and 10 of 10 pass at 17 of 20', (t) => {
  const directory = repository(t, {
    'frontend/src/a.ts': LOGIC,
    'intake-server/src/b.ts': LOGIC,
  })
  write(directory, {
    'frontend/src/a.ts': GROWN(10),
    'intake-server/src/b.ts': GROWN(10),
    ...unitReport('frontend', { 'src/a.ts': { hit: span(6, 12), missed: span(13, 15) } }),
    ...unitReport('intake-server', { 'src/b.ts': { hit: span(6, 15) } }),
  })
  const result = ruled(directory)
  assert.deepEqual([result.lines, result.covered, result.rules], [20, 17, []])
})

test('a new file under 80 percent is reported even when the change as a whole passes', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  write(directory, {
    'frontend/src/a.ts': GROWN(20),
    'frontend/src/fresh.ts': steps('fresh', 10),
    ...unitReport('frontend', {
      'src/a.ts': { hit: span(6, 25) },
      'src/fresh.ts': { hit: span(2, 6), missed: span(7, 11) },
    }),
  })
  const result = ruled(directory)
  assert.deepEqual([result.lines, result.covered], [30, 25])
  assert.deepEqual(result.rules, ['written-lines-new-file frontend/src/fresh.ts'])
  assert.equal(
    result.violations[0].message,
    'unit tests run 5 of the 10 lines of this new file (50.0%); the rule is 80%. Not run: 7-11',
  )
})

test('a new helper that only a feature test runs is reported', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  write(directory, {
    'frontend/src/helper.ts': steps('helper', 10),
    ...unitReport('frontend', { 'src/helper.ts': { missed: span(2, 11) } }),
    'coverage/frontend/other/lcov.info': lcovOf({ 'src/helper.ts': { hit: span(2, 11) } }),
  })
  assert.deepEqual(ruled(directory).rules, [
    'written-lines (pull request)',
    'written-lines-new-file frontend/src/helper.ts',
  ])
})

test('under ten written lines, two may be uncovered and three may not', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  write(directory, {
    'frontend/src/fresh.ts': steps('fresh', 6),
    ...unitReport('frontend', { 'src/fresh.ts': { hit: span(2, 5), missed: [6, 7] } }),
  })
  assert.deepEqual(ruled(directory).rules, [])
  write(
    directory,
    unitReport('frontend', { 'src/fresh.ts': { hit: span(2, 4), missed: [5, 6, 7] } }),
  )
  assert.deepEqual(ruled(directory).rules, [
    'written-lines (pull request)',
    'written-lines-new-file frontend/src/fresh.ts',
  ])
  // At ten the percentage decides: two uncovered of ten is 80 percent.
  write(directory, {
    'frontend/src/fresh.ts': steps('fresh', 10),
    ...unitReport('frontend', { 'src/fresh.ts': { hit: span(2, 9), missed: [10, 11] } }),
  })
  assert.deepEqual(ruled(directory).rules, [])
})

test('test files, forwarding, markup, SQL, route and workflow files and entry points are left out; process and transport files count', (t) => {
  const directory = repository(t, {
    'intake-server/src/a.ts': LOGIC,
    [REGISTER_FILE]: registerOf({
      transportFiles: ['contracts/src/client-runtime.ts'],
      entryPoints: [
        {
          file: 'intake-server/src/worker-main.ts',
          test: 'intake-server/src/worker-main.functional.test.ts',
        },
      ],
    }),
  })
  const missed = { missed: span(1, 20) }
  write(directory, {
    'intake-server/src/a.test.ts': steps('a', 10),
    'intake-server/src/things.repository.ts': steps('things', 10),
    'intake-server/src/reads.ts': `import { readOne } from './one.ts'\n${Array.from(
      { length: 10 },
      (_, n) => `export const read${n} = (id) => readOne(id)\n`,
    ).join('')}`,
    'intake-server/src/start.ts': `import { spawn } from 'node:child_process'\n${Array.from(
      { length: 10 },
      (_, n) => `export const start${n} = (path) => spawn(path)\n`,
    ).join('')}`,
    'intake-server/src/things/routes.ts': steps('routes', 10),
    'intake-server/src/flow.ts': `import { DBOS } from '@dbos-inc/dbos-sdk'\n${steps('flow', 10)}export const used = DBOS\n`,
    'intake-server/src/worker-main.ts': steps('main', 10),
    'intake-server/src/both.ts': `import { spawn } from 'node:child_process'\n${QUERY}${steps('both', 10)}export const used = spawn\n`,
    'intake-server/src/spawn.ts': `${SPAWN}${steps('more', 10)}`,
    'contracts/src/client-runtime.ts': steps('send', 10),
    'frontend/src/Loading.tsx': Array.from(
      { length: 10 },
      (_, n) => `export function Loading${n}() {\n  return <p>Loading</p>\n}\n`,
    ).join(''),
    ...unitReport('frontend', { 'src/Loading.tsx': missed }),
    ...unitReport('intake-server', {
      'src/a.test.ts': missed,
      'src/things.repository.ts': missed,
      'src/reads.ts': missed,
      'src/start.ts': missed,
      'src/things/routes.ts': missed,
      'src/flow.ts': missed,
      'src/worker-main.ts': missed,
      'src/both.ts': missed,
      'src/spawn.ts': missed,
    }),
    ...unitReport('contracts', { 'src/client-runtime.ts': missed }),
  })
  const result = ruled(directory)
  assert.deepEqual(
    result.files.map(({ file }) => file),
    ['contracts/src/client-runtime.ts', 'intake-server/src/spawn.ts'],
  )
})

test('a comment added to an uncovered line does not make it a written line', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': GROWN(10) })
  write(directory, {
    'frontend/src/a.ts': GROWN(10).replaceAll(')\n', ') // why\n'),
    ...unitReport('frontend', { 'src/a.ts': { missed: span(1, 16) } }),
  })
  const result = ruled(directory)
  assert.deepEqual([result.lines, result.rules], [0, []])
})

test('a moved function and a renamed file write nothing, and copied code counts in full', (t) => {
  const directory = repository(t, {
    'frontend/src/a.ts': `${LOGIC}\n${steps('moved', 4)}`,
    'frontend/src/old.ts': steps('renamed', 4),
    'frontend/src/kept.ts': steps('kept', 4),
  })
  renameSync(join(directory, 'frontend/src/old.ts'), join(directory, 'frontend/src/new.ts'))
  const everyLine = { missed: span(1, 30) }
  write(directory, {
    'frontend/src/a.ts': LOGIC,
    'frontend/src/b.ts': steps('moved', 4),
    'frontend/src/copy.ts': steps('kept', 4),
    ...unitReport('frontend', {
      'src/a.ts': everyLine,
      'src/b.ts': everyLine,
      'src/new.ts': everyLine,
      'src/copy.ts': everyLine,
    }),
  })
  const result = ruled(directory)
  assert.deepEqual(
    result.files.map(({ file, lines }) => [file, lines]),
    [['frontend/src/copy.ts', 6]],
  )
})

test('a suite that was not measured is named and left out, and hides no violation in another', (t) => {
  const directory = repository(t, {
    'frontend/src/a.ts': LOGIC,
    'intake-server/src/b.ts': LOGIC,
  })
  write(directory, {
    'frontend/src/a.ts': GROWN(10),
    'intake-server/src/b.ts': GROWN(10),
    ...unitReport('intake-server', { 'src/b.ts': { hit: span(6, 15) } }),
  })
  const passing = ruled(directory)
  assert.deepEqual([passing.lines, passing.unmeasured, passing.rules], [10, ['frontend'], []])

  // The collector's verdict decides, whatever reports are on disk.
  write(directory, {
    ...unitReport('frontend', { 'src/a.ts': { hit: span(6, 15) } }),
    ...unitReport('intake-server', { 'src/b.ts': { hit: span(6, 10), missed: span(11, 15) } }),
  })
  const failing = ruled(directory, { measured: { frontend: false, 'intake-server': true } })
  assert.deepEqual(failing.unmeasured, ['frontend'])
  assert.deepEqual(failing.rules, ['written-lines (pull request)'])

  const none = ruled(directory, { measured: {} })
  assert.deepEqual([none.measured, none.rules], [[], []])
  assert.match(
    renderSummary(none, true),
    /^### Written lines\n\nNo unit level was measured, so the rule was not applied\.\n/,
  )
})

test('a written file its suite’s report does not hold is named, and a verdict with no report stops the run', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  write(directory, {
    'frontend/src/a.ts': GROWN(10),
    ...unitReport('frontend', { 'src/other.ts': { hit: [1] } }),
  })
  const result = ruled(directory)
  assert.deepEqual([result.unrecorded, result.rules], [['frontend/src/a.ts'], []])
  assert.throws(
    () => ruled(directory, { measured: { contracts: true } }),
    /contracts's unit level is said to be measured, and .*lcov\.info is missing/,
  )
})

test('a comparison commit that cannot be read is a written-lines violation', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  const result = ruled(directory, { comparison: 'first-parent' })
  assert.deepEqual(result.rules, ['comparison-unreadable HEAD^1'])
})

const WRITTEN_COMMAND = join(root, 'tooling/test-obligations/written-lines.cjs')

function writtenCommand(directory, ...args) {
  return spawnSync(
    process.execPath,
    [WRITTEN_COMMAND, '--root', directory, '--coverage', join(directory, 'coverage'), ...args],
    { encoding: 'utf8' },
  )
}

test('the written-lines command exits 1 on a violation, 0 when only reporting, and writes a summary', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  write(directory, {
    'frontend/src/a.ts': GROWN(10),
    ...unitReport('frontend', { 'src/a.ts': { hit: span(6, 12), missed: span(13, 15) } }),
  })
  const failed = writtenCommand(directory)
  assert.equal(failed.status, 1)
  assert.match(
    failed.stdout,
    /^written lines: unit tests run 7 of the 10 lines this change writes \(70\.0%\); the rule is 80% over the change, and each new file is held to the rule for its own lines\n/,
  )
  assert.match(
    failed.stdout,
    /\nwritten-lines {2}\(pull request\) {2}unit tests run 7 of the 10 lines/,
  )

  const summary = join(directory, 'summary.md')
  const reported = writtenCommand(
    directory,
    '--report-only',
    '--summary-file',
    summary,
    '--measured',
    'frontend=true',
    '--measured',
    'contracts=',
  )
  assert.equal(reported.status, 0)
  assert.equal(
    readFileSync(summary, 'utf8'),
    [
      '### Written lines',
      '',
      'Unit tests run 7 of the 10 lines this change writes (70.0%); the rule is 80% over the change, and each new file is held to the rule for its own lines.',
      '',
      '1 under the rule. This is a report; nothing fails on it yet.',
      '',
      '| File | Written | Run | Not run |',
      '| --- | --- | --- | --- |',
      '| `frontend/src/a.ts` | 10 | 7 | 13-15 |',
      '',
      '',
    ].join('\n'),
  )

  // A verdict with no report means the wiring is broken.
  const broken = writtenCommand(directory, '--measured', 'contracts=true')
  assert.equal(broken.status, 1)
  assert.match(broken.stdout, /^written lines: could not finish: contracts's unit level/)
  assert.equal(writtenCommand(directory, '--measured', 'contracts=true', '--report-only').status, 0)
})

test('the written-lines command fails on a measured suite beside an unmeasured one, and passes when none was measured', (t) => {
  const directory = repository(t, {
    'frontend/src/a.ts': LOGIC,
    'intake-server/src/b.ts': LOGIC,
  })
  write(directory, {
    'frontend/src/a.ts': GROWN(10),
    'intake-server/src/b.ts': GROWN(10),
    ...unitReport('frontend', { 'src/a.ts': { hit: span(6, 15) } }),
    ...unitReport('intake-server', { 'src/b.ts': { hit: span(6, 10), missed: span(11, 15) } }),
  })
  const summary = join(directory, 'summary.md')
  const failed = writtenCommand(
    directory,
    '--summary-file',
    summary,
    '--measured',
    'frontend=false',
    '--measured',
    'intake-server=true',
  )
  assert.equal(failed.status, 1)
  const text = readFileSync(summary, 'utf8')
  assert.match(text, /\nNot measured, so left out: frontend\.\n/)
  assert.match(text, /\n1 under the rule\.\n/)
  assert.match(text, /\| `intake-server\/src\/b\.ts` \| 10 \| 5 \| 11-15 \|/)

  // A test job that failed or was cancelled leaves nothing to judge, and that is not a failure.
  const none = writtenCommand(
    directory,
    '--measured',
    'frontend=false',
    '--measured',
    'intake-server=false',
  )
  assert.equal(none.status, 0)
  assert.match(
    none.stdout,
    /^written lines: no unit level was measured, so the rule was not applied\n/,
  )
})

test('the written-lines command refuses arguments it does not know', (t) => {
  const directory = repository(t, { 'frontend/src/a.ts': LOGIC })
  for (const args of [
    ['--measured', 'backend=true'],
    ['--measured', 'frontend=yes'],
    ['--measured'],
    ['--comparison', 'nearest'],
    ['--fix'],
  ]) {
    const result = writtenCommand(directory, ...args)
    assert.equal(result.status, 2, args.join(' '))
    assert.match(result.stderr, /^written lines: .*\nusage: /)
  }
  const bare = spawnSync(process.execPath, [WRITTEN_COMMAND], { encoding: 'utf8' })
  assert.match(bare.stderr, /^written lines: --coverage needs a directory\n/)
})

// ----- the comparison commit -----

test('on a pull request and on a push to main the comparison is the first parent', (t) => {
  const directory = repository(t, LISTED)
  git(directory, 'checkout', '--quiet', '-b', 'change')
  write(directory, {
    'intake-server/src/fresh.ts': LOGIC,
    [GAP_LIST]:
      '# kinds: unit-test, integration-test, functional-test, server-flow-test, ui-flow-test\nintake-server/src/fresh.ts unit-test\nintake-server/src/old.ts unit-test\n',
  })
  git(directory, 'add', '--all')
  git(directory, 'commit', '--quiet', '--message', 'change')
  git(directory, 'checkout', '--quiet', 'main')
  git(directory, 'merge', '--quiet', '--no-ff', '--message', 'merge', 'change')
  const result = check({ root: directory, comparison: 'first-parent' })
  assert.deepEqual(rules(result), ['new-entry intake-server/src/fresh.ts'])
  assert.equal(result.comparison.commit, git(directory, 'rev-parse', 'HEAD^1').trim())
})

test('a comparison commit that cannot be read is a violation, and the other rules still run', (t) => {
  const directory = repository(t, LISTED)
  git(directory, 'update-ref', '-d', 'refs/remotes/origin/main')
  write(directory, { 'intake-server/src/fresh.ts': LOGIC })
  assert.deepEqual(rules(check({ root: directory })), [
    'comparison-unreadable origin/main',
    'no-unit-test intake-server/src/fresh.ts',
  ])
  // A first commit has no parent.
  assert.deepEqual(rules(check({ root: directory, comparison: 'first-parent' })), [
    'comparison-unreadable HEAD^1',
    'no-unit-test intake-server/src/fresh.ts',
  ])
})

// ----- the command -----

const command = join(root, 'tooling/test-obligations/check.cjs')

function run(directory, ...args) {
  return spawnSync(process.execPath, [command, '--root', directory, ...args], { encoding: 'utf8' })
}

test('the command exits 1 on a violation and names the file, the rule and the fix', (t) => {
  const directory = repository(t, LISTED)
  assert.equal(run(directory).status, 0)
  write(directory, { 'intake-server/src/fresh.ts': LOGIC })
  const failed = run(directory)
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stdout, /no-unit-test\s+intake-server\/src\/fresh\.ts/)
  assert.match(failed.stdout, /fresh\.test\.ts/)
})

test('--report-only prints the same and exits 0, and writes the summary file', (t) => {
  const directory = repository(t, LISTED)
  write(directory, { 'intake-server/src/fresh.ts': LOGIC })
  const summary = join(directory, 'summary.md')
  const reported = run(directory, '--report-only', '--summary-file', summary)
  assert.equal(reported.status, 0, reported.stderr)
  assert.match(reported.stdout, /no-unit-test\s+intake-server\/src\/fresh\.ts/)
  assert.match(readFileSync(summary, 'utf8'), /### Test obligations/)
  assert.match(readFileSync(summary, 'utf8'), /intake-server\/src\/fresh\.ts/)
})

test('a source file that does not parse is named, and a report-only run still passes', (t) => {
  const directory = repository(t, LISTED)
  write(directory, { 'intake-server/src/broken.ts': 'export function (\n' })
  const failed = run(directory)
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(
    failed.stdout,
    /could not finish: .*intake-server\/src\/broken\.ts|could not finish: .*broken\.ts/,
  )
  const summary = join(directory, 'summary.md')
  const reported = run(directory, '--report-only', '--summary-file', summary)
  assert.equal(reported.status, 0, reported.stderr)
  assert.match(readFileSync(summary, 'utf8'), /could not finish/)
})

test('--update writes the list and says what changed', (t) => {
  const directory = repository(t, LISTED)
  write(directory, { 'intake-server/src/old.test.ts': TEST_OF('./old.ts') })
  const updated = run(directory, '--update')
  assert.equal(updated.status, 0, updated.stdout + updated.stderr)
  assert.match(updated.stdout, /removed 1 entry/)
  assert.equal(readFileSync(join(directory, GAP_LIST), 'utf8'), listOf())
})

test('the command exits 2 for an argument it does not know', (t) => {
  const directory = repository(t, LISTED)
  assert.equal(run(directory, '--nope').status, 2)
  assert.equal(run(directory, '--comparison', 'yesterday').status, 2)
})

// ----- the report of under-covered files -----

const lcov = (records) =>
  records
    .map(
      ([file, lines, hit, branches, taken]) =>
        `SF:${file}\nLF:${lines}\nLH:${hit}\nBRF:${branches}\nBRH:${taken}\nend_of_record\n`,
    )
    .join('')

test('the report lists files under 80 percent of lines or 70 percent of branches, by level', (t) => {
  const directory = repository(t, LISTED)
  write(directory, {
    'coverage/intake-server/unit/lcov.info': lcov([
      ['src/well.ts', 10, 8, 10, 7],
      ['src/lines.ts', 10, 7, 0, 0],
      ['src/branches.ts', 10, 10, 10, 6],
      ['src/empty.ts', 0, 0, 0, 0],
    ]),
    'coverage/intake-server/other/lcov.info': lcov([['src/well.ts', 10, 0, 0, 0]]),
  })
  const reported = run(directory, '--coverage', join(directory, 'coverage'))
  assert.equal(reported.status, 0, reported.stderr)
  assert.match(reported.stdout, /intake-server, unit level: 2 of 3 files under/)
  assert.match(reported.stdout, /src\/lines\.ts\s+70\.0% of lines/)
  assert.match(reported.stdout, /src\/branches\.ts\s+100\.0% of lines, 60\.0% of branches/)
  assert.doesNotMatch(reported.stdout, /src\/empty\.ts/)
  assert.match(reported.stdout, /intake-server, other level: 1 of 1 files under/)
  assert.match(reported.stdout, /contracts: not measured/)
})

// ----- the job -----

test('the job has no condition, reads the first parent and fails on a violation', () => {
  const workflow = readFileSync(join(root, '.github/workflows/lint.yml'), 'utf8')
  const start = workflow.indexOf('\n  obligations:\n')
  assert.notEqual(start, -1)
  // Up to the next job's key, or the comment above it.
  const job = workflow.slice(start + 1).split(/\n {2}(?:[a-z-]+:|# )/)[0]
  assert.match(job, /name: Test obligations\n/)
  // A condition would leave some pull request without a result once the check is required.
  assert.doesNotMatch(job, /^\s*if:/m)
  assert.match(job, /fetch-depth: 2\n/)
  assert.match(
    job,
    /run: pnpm test:obligations --comparison first-parent --summary-file "\$GITHUB_STEP_SUMMARY"\n/,
  )
  // Nothing in the job may swallow the checker's exit code.
  assert.doesNotMatch(job, /--report-only|continue-on-error|\|\| true/)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.scripts['test:obligations'], 'node tooling/test-obligations/check.cjs')
  // The caller must not gate it either: on drafts, on paths or on another job's result. Only the
  // nightly and manual runs, which no pull request waits for, leave it out.
  const caller = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
  const called = caller.slice(caller.indexOf('\n  lint:\n') + 1).split(/\n {2}[a-z-]+:\n/)[0]
  assert.match(called, /needs: changes\n[^]*\n {4}uses: \.\/\.github\/workflows\/lint\.yml\n/)
  assert.deepEqual(called.match(/^\s*if:.*$/gm), [
    "    if: ${{ github.event_name == 'pull_request' || github.event_name == 'push' }}",
  ])
})

test('every push to main runs the same job in a run no later push can cancel', () => {
  const jobIn = (name) => {
    const workflow = readFileSync(join(root, '.github/workflows', name), 'utf8')
    const start = workflow.indexOf('\n  obligations:\n')
    assert.notEqual(start, -1, name)
    return workflow
      .slice(start + 1)
      .split(/\n {2}(?:[a-z-]+:|# )/)[0]
      .trim()
  }
  assert.equal(jobIn('main-obligations.yml'), jobIn('lint.yml'))

  const workflow = readFileSync(join(root, '.github/workflows/main-obligations.yml'), 'utf8')
  // No path filter, so no push goes unread.
  assert.match(workflow, /\non:\n {2}push:\n {4}branches: \[main\]\n\npermissions:\n/)
  // A group cancels its waiting run when another arrives, whatever cancel-in-progress says:
  // https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency
  assert.doesNotMatch(workflow, /^\s*(?:concurrency|cancel-in-progress):/m)
})

test('the Coverage job checks the written lines of a pull request, and fails on a violation', () => {
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
  const start = workflow.indexOf('\n  coverage:\n')
  assert.notEqual(start, -1)
  const job = workflow.slice(start + 1).split(/\n {2}[a-z-]+:\n/)[0]
  assert.match(job, /uses: actions\/checkout@v5\n {8}with:\n(?: {10}#.*\n)* {10}fetch-depth: 2\n/)

  const gather = job.indexOf('name: Gather the reports\n')
  const report = job.indexOf('name: Check the lines the pull request writes\n')
  assert.ok(gather !== -1 && gather < report)
  assert.equal(job.indexOf('name: Check the lines the pull request writes\n'), report)
  const step = job.slice(report).split(/\n {6}- /)[0]
  // A push to main has no pull request to judge.
  assert.match(
    step,
    /\n {8}if: \$\{\{ !cancelled\(\) && github\.event_name == 'pull_request' \}\}\n/,
  )
  // The checker's exit code is the step's, and so is its install's: a checker that could not
  // start must not read as a pass.
  const setup = job.indexOf('uses: pnpm/action-setup@')
  const frozen = job.indexOf('run: pnpm install --frozen-lockfile\n')
  assert.ok(gather < setup && setup < frozen && frozen < report)
  const install = job.slice(setup, report)
  assert.doesNotMatch(`${install}${step}`, /continue-on-error|--report-only|\|\| true/)
  const command = step.slice(step.indexOf('run: >-')).replace(/\s+/g, ' ')
  assert.ok(
    command.startsWith(
      'run: >- node tooling/test-obligations/written-lines.cjs --coverage coverage --comparison first-parent --summary-file "$GITHUB_STEP_SUMMARY" ',
    ),
  )
  // Each suite's verdict is the collector's for its unit level.
  for (const suite of Object.keys(tool('inventory.cjs').PACKAGES)) {
    const variable = `${suite.toUpperCase().replaceAll('-', '_')}_UNIT`
    assert.ok(command.includes(` --measured "${suite}=$${variable}"`), suite)
    assert.ok(step.includes(`${variable}: \${{ steps.gather.outputs.${suite}-unit }}\n`), suite)
  }
})

// ----- on this repository -----

// The check reports and fails nothing yet, so this holds only what must be true while it does: a
// missing test or a stale entry on some branch must not fail the tooling suite.
test('the repository’s gap list is well formed, and the check reads every source file', () => {
  const result = check({ root })
  const broken = ['gap-list-format', 'unknown-kind']
  assert.deepEqual(
    result.violations.filter((violation) => broken.includes(violation.rule)),
    [],
  )
  assert.ok(result.logicFiles > 0)
})
