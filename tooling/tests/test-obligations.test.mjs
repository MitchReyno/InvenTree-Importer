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

const { check, GAP_LIST, update } = tool('check.cjs')
const { classOf } = tool('classify.cjs')
const { parseGapList, formatGapList } = tool('gap-list.cjs')
const { inventory, isInventoryFile } = tool('inventory.cjs')
const { isUnitLevelTest, projectOfTest } = tool('levels.cjs')
const { carriedFiles, movedLines } = tool('moved.cjs')
const { unitObligations } = tool('obligations.cjs')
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
    ['unit-test'],
    files.map((file) => ({ file, kind: 'unit-test' })),
  )

const rules = (result) =>
  result.violations.map((violation) => `${violation.rule} ${violation.file}`)

// ----- the inventory -----

test('the inventory is the source under src, without tests, declarations, test support and generated code', (t) => {
  const directory = repository(t, {
    'frontend/src/app.tsx': LOGIC,
    'frontend/src/app.test.tsx': '',
    'frontend/src/vite-env.d.ts': '',
    'frontend/src/test/server.ts': LOGIC,
    'frontend/src/test-setup.ts': LOGIC,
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

test('a component file is read as TSX, and a file that does not parse is refused by name', () => {
  assert.equal(classOf('export function A() {\n  return <b>a</b>\n}\n', 'A.tsx'), 'logic')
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
      'frontend/src/components/Button.tsx': 'export function Button() {\n  return null\n}\n',
      'frontend/src/components/Button.test.tsx': TEST_OF('./Button', 'Button'),
      'frontend/src/components/index.ts': "export { Button } from './Button'\n",
      'frontend/src/components/Card.tsx': 'export function Card() {\n  return null\n}\n',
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
  [GAP_LIST]: '# kinds: unit-test\nintake-server/src/old.ts unit-test\n',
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
      '# kinds: unit-test\nintake-server/src/fresh.ts unit-test\nintake-server/src/old.ts unit-test\n',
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
      '# kinds: unit-test\nintake-server/src/names.ts unit-test\nintake-server/src/old.ts unit-test\n',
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
  [GAP_LIST]: '# kinds: unit-test\nintake-server/src/big.ts unit-test\n',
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
      '# kinds: unit-test\nintake-server/src/big.ts unit-test\nintake-server/src/copy.ts unit-test\n',
  })
  assert.deepEqual(rules(check({ root: directory })), ['new-entry intake-server/src/copy.ts'])
})

test('code moved out of a file that was not listed does not carry a gap', (t) => {
  const directory = repository(t, {
    ...SPLIT_LISTED,
    'intake-server/src/big.test.ts': TEST_OF('./big.ts', 'first'),
    [GAP_LIST]: '# kinds: unit-test\n',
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
      '# kinds: unit-test, smoke-test\nintake-server/src/old.ts smoke-test\nintake-server/src/old.ts unit-test\n',
  })
  assert.deepEqual(rules(check({ root: directory })), [
    'unknown-kind intake-server/src/old.ts',
    `unknown-kind ${GAP_LIST}`,
  ])
})

test('a header that leaves out a kind the checker knows is reported', (t) => {
  const directory = repository(t, LISTED)
  write(directory, { [GAP_LIST]: '# kinds:\nintake-server/src/old.ts unit-test\n' })
  assert.deepEqual(rules(check({ root: directory })), [`gap-list-format ${GAP_LIST}`])
  assert.match(check({ root: directory }).violations[0].message, /does not name unit-test/)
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

// ----- the comparison commit -----

test('on a pull request and on a push to main the comparison is the first parent', (t) => {
  const directory = repository(t, LISTED)
  git(directory, 'checkout', '--quiet', '-b', 'change')
  write(directory, {
    'intake-server/src/fresh.ts': LOGIC,
    [GAP_LIST]:
      '# kinds: unit-test\nintake-server/src/fresh.ts unit-test\nintake-server/src/old.ts unit-test\n',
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

test('the reporting job has no condition, reads the first parent and fails nothing', () => {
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
    /run: pnpm test:obligations --report-only --comparison first-parent --summary-file "\$GITHUB_STEP_SUMMARY"\n/,
  )
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.scripts['test:obligations'], 'node tooling/test-obligations/check.cjs')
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
