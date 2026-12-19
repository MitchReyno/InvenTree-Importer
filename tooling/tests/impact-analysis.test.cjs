'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const test = require('node:test')

const { leafKind, namesFile, sameWhenFormatted } = require('../impact-analysis/classify.cjs')
const { entriesOf, uncoveredEntries } = require('../impact-analysis/record.cjs')
const { changedSymbols, exportedNames } = require('../impact-analysis/symbols.cjs')

const ROOT = resolve(__dirname, '../..')
const CLI = join(ROOT, 'tooling/impact-analysis/cli.cjs')
const SUMMARY = 'Checked every importer and reference listed; callers still match the new shape.'
const ADVERSARIAL =
  'Tried an empty input, a renamed path and an event between the two calls; each kept the new shape.'
const ACK = ['ack', '--summary', SUMMARY, '--adversarial', ADVERSARIAL]

/** A disposable repository with one commit of `files`, isolated from the user's git config. */
function repository(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), 'impact-analysis-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const globalConfig = join(cwd, '.test-gitconfig')
  writeFileSync(globalConfig, '')
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' }
  for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'SKIP']) {
    delete env[name]
  }
  const exec = (command, args, expected = 0) => {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' })
    assert.equal(result.error, undefined)
    const output = `${result.stdout}${result.stderr}`
    assert.equal(result.status, expected, `${command} ${args.join(' ')}\n${output}`)
    return output
  }
  const git = (...args) => exec('git', args)
  const write = (path, text) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), text)
  }
  const impact = (args, expected = 0) => exec(process.execPath, [CLI, ...args], expected)
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Impact test')
  git('config', 'user.email', 'impact-test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  write('.gitignore', '.test-gitconfig\n')
  for (const [path, text] of Object.entries(files)) {
    write(path, text)
  }
  git('add', '-A')
  git('commit', '--quiet', '-m', 'initial')
  return { cwd, git, write, impact, exec }
}

const BASE_FILES = {
  'package.json': JSON.stringify({ name: 'root', scripts: { check: 'node tests/named.test.cjs' } }),
  'app/package.json': JSON.stringify({
    name: '@test/app',
    imports: { '#/*': './src/*' },
    scripts: { listed: 'node --test tests/listed.test.ts' },
  }),
  'app/tests/listed.test.ts': 'export {}\n',
  'app/src/price.ts': 'export function price(cents: number) {\n  return cents / 100\n}\n',
  'app/src/cart.ts':
    "import { price } from './price.js'\n\nexport function total(items: number[]) {\n  return items.map(price)\n}\n",
  'app/src/checkout.ts':
    "import { total } from '#/cart.ts'\n\nexport const pay = () => total([1])\n",
  'app/tests/cart.test.ts': "import { total } from '../src/cart.js'\n\ntotal([])\n",
  'tests/named.test.cjs': "require('node:assert')\n",
  'py/tests/__init__.py': '',
  'py/tests/test_shared.py': 'def make():\n    return 1\n',
  'py/tests/test_uses.py': 'from tests.test_shared import make\n',
  'py/tests/test_alone.py': 'def test_alone():\n    pass\n',
  'docs/guide.md': '# Guide\n\nPrices come from `price`.\n',
  'docs/read-by-code.md': '# Read by code\n',
  'tools/load.cjs': "require('node:fs').readFileSync('docs/read-by-code.md')\n",
  'py/pkg/__init__.py': '',
  'py/pkg/rates.py': 'RATE = 2\n\n\ndef rate():\n    return RATE\n',
  'py/pkg/use.py': 'from pkg.rates import rate\nfrom . import rates\n',
  'py/pkg/registry.py': 'from . import (\n    rates,  # the rate table\n    use,\n)\n',
}

test('leaf files are recognised, and instructions never are', () => {
  assert.equal(leafKind('docs/guide.md'), 'docs')
  assert.equal(leafKind('docs/assets/shot.png'), 'docs')
  assert.equal(leafKind('openspec/changes/x/tasks.md'), 'plan')
  assert.equal(leafKind('app/tests/cart.test.ts'), 'test')
  assert.equal(leafKind('backend/tests/test_rates.py'), 'test')
  for (const path of [
    'AGENTS.md',
    'frontend/CLAUDE.md',
    '.claude/skills/x/SKILL.md',
    '.agents/skills/x/SKILL.md',
    'openspec/specs/x/spec.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'app/tests/support.ts',
    'backend/tests/conftest.py',
  ]) {
    assert.equal(leafKind(path), null, path)
  }
})

test('a file is named by its path, its path from the reader, or a distinctive basename', () => {
  const tools = 'tools/load.cjs'
  assert.ok(namesFile('docs/read-by-code.md', "join('docs', 'read-by-code.md')", tools))
  assert.ok(namesFile('docs/x/README.md', 'see docs/x/README.md', tools))
  assert.ok(!namesFile('docs/x/README.md', 'see the README.md', tools))
  assert.ok(namesFile('README.md', "read('README.md')", tools))
  assert.ok(!namesFile('README.md', "read('frontend/README.md')", tools))
  assert.ok(!namesFile('docs/guide.md', 'my-guide.md', tools))
  assert.ok(namesFile('docs/README.md', "read('./README.md')", 'docs/build.cjs'))
  assert.ok(!namesFile('docs/README.md', "read('./README.md')", 'frontend/build.cjs'))
  const manifest = 'intake-server/package.json'
  const script = '"test": "node --test tests/unit/a.test.ts tests/event-kinds.test.ts"'
  assert.ok(namesFile('intake-server/tests/event-kinds.test.ts', script, manifest))
  assert.ok(
    namesFile('intake-server/README.md', 'see README.md', 'frontend/scripts/x.cjs') === false,
  )
  assert.ok(
    namesFile(
      'intake-server/README.md',
      "join(dir, '../README.md')",
      'intake-server/scripts/x.cjs',
    ),
  )
})

test('formatting-only means Prettier formats both versions the same', async () => {
  assert.ok(await sameWhenFormatted('x.ts', 'foo(a, b)\n', 'foo(\n  a,\n  b,\n)\n'))
  assert.ok(await sameWhenFormatted('x.ts', "const a = 'x'\n", 'const a = "x"\n'))
  assert.ok(await sameWhenFormatted('x.css', 'a{color:red}\n', 'a {\n  color: red;\n}\n'))
  assert.ok(!(await sameWhenFormatted('x.ts', 'return x\n', 'returnx\n')))
  assert.ok(!(await sameWhenFormatted('x.ts', 'same\n', 'same\n')))
  assert.ok(!(await sameWhenFormatted('x.ts', "const m = 'PAUSE   '\n", "const m = 'PAUSE '\n")))
  assert.ok(!(await sameWhenFormatted('x.ts', 'const m = `a\n  b`\n', 'const m = `a\nb`\n')))
  assert.ok(
    !(await sameWhenFormatted('x.ts', 'const r = /date code/\n', 'const r = /date  code/\n')),
  )
  assert.ok(
    !(await sameWhenFormatted('x.ts', "a('x\n", "a( 'x\n")),
    'a version that does not parse',
  )
})

test('exports are read from ESM, CommonJS and Python modules', () => {
  const esm =
    'export function a() {}\nexport const b = 1\nexport { c as d, e }\nfunction hidden() {}\n'
  assert.deepEqual([...exportedNames(esm, 'script')].sort(), ['a', 'b', 'd', 'e'])
  const cjs = 'function a() {}\nmodule.exports = { a, b: other }\nexports.c = 1\n'
  assert.deepEqual([...exportedNames(cjs, 'script')].sort(), ['a', 'b', 'c', 'default'])
  const python =
    'def run():\n    def inner():\n        pass\n\nclass Job:\n    pass\n_private = 1\nLIMIT = 3\n'
  assert.deepEqual([...exportedNames(python, 'python')].sort(), ['Job', 'LIMIT', 'run'])
})

// Each row: a module before and after, and the public names that must be reported as removed
// and added. Together they cover every export form the surface reads.
const EXPORT_TRANSITIONS = [
  [
    'default to named',
    'export default function App() {}\n',
    'export function App() {}\n',
    ['default'],
    ['App'],
  ],
  [
    'rename under default',
    'export default function App() {}\n',
    'export default function Shell() {}\n',
    [],
    [],
  ],
  ['default expression', 'export default 1\n', 'export const one = 1\n', ['default'], ['one']],
  ['named declaration', 'export const a = 1, b = 2\n', 'export const a = 1\n', ['b'], []],
  ['destructured', 'export const { a, b: [c] } = x\n', 'export const { a } = x\n', ['c'], []],
  ['class and type', 'export class A {}\nexport type T = 1\n', 'export class A {}\n', ['T'], []],
  [
    'list with alias',
    'const a = 1\nexport { a as b }\n',
    'const a = 1\nexport { a }\n',
    ['b'],
    ['a'],
  ],
  ['inline type', "export { type V, w } from './x'\n", "export { w } from './x'\n", ['V'], []],
  ['namespace re-export', "export * as tools from './t'\n", '', ['tools'], []],
  ['CommonJS object', 'module.exports = { a, b: c }\n', 'module.exports = { a }\n', ['b'], []],
  ['CommonJS property', 'exports.a = 1\nmodule.exports.b = 2\n', 'exports.a = 1\n', ['b'], []],
  [
    'value to type-only',
    "export { useApi } from './a'\n",
    "export { type useApi } from './a'\n",
    ['useApi'],
    [],
  ],
  [
    'type list stays type',
    "export type { T } from './a'\n",
    "export { type T } from './a'\n",
    [],
    [],
  ],
  ['interface removed', 'export interface I {}\n', '', ['I'], []],
  ['CommonJS whole value', 'module.exports = run\n', 'module.exports = { run }\n', [], ['run']],
]

test('the export surface reports every removed and added public name', () => {
  for (const [name, before, after, removed, added] of EXPORT_TRANSITIONS) {
    const symbols = changedSymbols('m.ts', before, after, null)
    assert.deepEqual(symbols.removedExports, removed, `${name}: removed`)
    assert.deepEqual(symbols.addedExports, added, `${name}: added`)
  }
})

test('removed exports include inline type exports and whole-module re-exports', () => {
  const before = "export { type ViewLayout, other } from './x'\nexport * from './Picker'\n"
  const after = "export { other } from './x'\n"
  const hunks = [{ oldStart: 1, oldCount: 2, newStart: 1, newCount: 1 }]
  const symbols = changedSymbols('index.ts', before, after, hunks)
  assert.deepEqual(symbols.removedExports, ['ViewLayout'])
  assert.deepEqual(symbols.removedReExports, ['./Picker'])
  const typeOnly = changedSymbols(
    'index.ts',
    "export * from './x'\n",
    "export type * from './x'\n",
    null,
  )
  assert.deepEqual(typeOnly.removedReExports, ['./x'], 'a wildcard that became type-only')
  const stillType = changedSymbols(
    'index.ts',
    "export type * from './x'\n",
    "export type * from './x'\n",
    null,
  )
  assert.deepEqual(stillType.removedReExports, [])
  const repointed = changedSymbols(
    'index.ts',
    "export { run } from './old'\n",
    "export { run } from './new'\n",
    null,
  )
  assert.deepEqual(repointed.reachable, ['run'], 'a re-export with a new source')
  const deleted = changedSymbols('allow.cjs', 'module.exports = { CAPABILITIES }\n', null, null)
  assert.ok(
    deleted.removedExports.includes('default'),
    'an ES importer takes module.exports as default',
  )
})

test('changed symbols name the enclosing declarations and removed exports', () => {
  const before = 'export function keep() {\n  return 1\n}\n\nexport function gone() {}\n'
  const after =
    'export function keep() {\n  const helper = (x) => x\n  return helper(2)\n}\n\nfunction local() {}\n'
  const hunks = [
    { oldStart: 2, oldCount: 1, newStart: 2, newCount: 2 },
    { oldStart: 5, oldCount: 1, newStart: 6, newCount: 1 },
  ]
  const symbols = changedSymbols('m.ts', before, after, hunks)
  assert.deepEqual(symbols.removedExports, ['gone'])
  assert.ok(symbols.touched.includes('keep'))
  assert.ok(symbols.touched.includes('helper'))
  assert.deepEqual(symbols.reachable.sort(), ['gone', 'keep'])
  const aliased = 'function digest(x) {\n  return x\n}\n\nexport { digest as planDigest }\n'
  const edited = aliased.replace('return x', 'return x + 1')
  const hunk = [{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }]
  assert.deepEqual(changedSymbols('p.ts', aliased, edited, hunk).reachable, ['planDigest'])
  const cjs = 'function digest(x) {\n  return x\n}\nmodule.exports = { planDigest: digest }\n'
  const cjsEdited = cjs.replace('return x', 'return x + 1')
  assert.deepEqual(changedSymbols('p.cjs', cjs, cjsEdited, hunk).reachable, ['planDigest'])
})

test('a record entry names the content before and after the change', () => {
  const change = {
    status: 'M',
    path: 'a.ts',
    oldPath: 'a.ts',
    oldMode: '100644',
    newMode: '100644',
  }
  const first = entriesOf([{ ...change, oldBlob: 'aaa', newBlob: 'ccc' }])
  const second = entriesOf([{ ...change, oldBlob: 'bbb', newBlob: 'ccc' }])
  assert.notEqual(first['a.ts'], second['a.ts'])
  assert.deepEqual(uncoveredEntries({ entries: first }, second), [
    { path: 'a.ts', why: 'changed since' },
  ])
  const odd = entriesOf([{ ...change, path: '__proto__', oldBlob: 'aaa', newBlob: 'ccc' }])
  assert.deepEqual(Object.keys(odd), ['__proto__'])
  const empty = JSON.parse('{"entries":{}}')
  assert.deepEqual(uncoveredEntries(empty, odd), [{ path: '__proto__', why: 'not covered' }])
})

test('the gate passes with nothing staged and with only a formatting change', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  impact(['gate'])
  write('app/src/price.ts', 'export function price(cents: number) {\n    return cents/100\n}\n')
  git('add', '-A')
  impact(['gate'])
  const status = impact(['status'])
  assert.match(status, /exempt {2}M app\/src\/price\.ts: formatting-only/)
  assert.match(status, /No impact analysis is needed/)
})

test('an unnamed doc, plan or test skips the surface search and still needs a judgment', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('docs/guide.md', '# Guide\n\nPrices come from `price`, in dollars.\n')
  write('app/tests/cart.test.ts', "import { total } from '../src/cart.js'\n\ntotal([1])\n")
  write('openspec/changes/x/notes.md', '# Notes\n')
  git('add', '-A')
  const status = impact(['status'])
  assert.match(status, /judgment M docs\/guide\.md: documentation/)
  assert.match(status, /judgment M app\/tests\/cart\.test\.ts: test file/)
  assert.match(status, /judgment A openspec\/changes\/x\/notes\.md: OpenSpec plan/)
  assert.doesNotMatch(status, /No impact analysis is needed/)
  impact(['gate'], 1)
  const report = impact(['report'])
  assert.match(report, /need a judgment only/)
  assert.match(report, /adversarial pass/)
  impact(ACK)
  impact(['gate'])
})

test('a leaf that code names is not exempt', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  // A display setting must not change how the search output is read.
  git('config', 'grep.column', 'true')
  write('tests/named.test.cjs', "require('node:assert/strict')\n")
  write('docs/read-by-code.md', '# Read by code, changed\n')
  write('app/tests/listed.test.ts', 'export const listed = true\n')
  write('py/tests/test_shared.py', 'def make():\n    return 2\n')
  write('py/tests/test_alone.py', 'def test_alone():\n    assert True\n')
  git('add', '-A')
  const refused = impact(['gate'], 1)
  assert.match(refused, /M app\/tests\/listed\.test\.ts/, 'named by its package manifest')
  assert.match(refused, /M py\/tests\/test_shared\.py/, 'imported by another test as a module')
  assert.match(refused, /test_alone/, 'an unnamed test still needs the judgment')
  assert.match(refused, /M tests\/named\.test\.cjs/)
  assert.match(refused, /M docs\/read-by-code\.md/)
  const status = impact(['status'])
  assert.match(status, /judgment M py\/tests\/test_alone\.py: test file/)
  assert.match(status, /docs\/read-by-code\.md \(named by tools\/load\.cjs:1\)/)
})

test('a named leaf is still exempt when its change is formatting only', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('app/tests/listed.test.ts', 'export {};\n')
  git('add', '-A')
  assert.match(impact(['status']), /exempt +M app\/tests\/listed\.test\.ts: formatting/)
  write('app/tests/listed.test.ts', 'export const listed = 1\n')
  git('add', '-A')
  assert.match(
    impact(['gate'], 1),
    /M app\/tests\/listed\.test\.ts/,
    'a real edit still needs analysis',
  )
})

test('a removed leaf is named by readers removed with it', (t) => {
  const { git, impact } = repository(t, BASE_FILES)
  git('rm', '--quiet', 'py/tests/test_shared.py', 'py/tests/test_uses.py')
  const refused = impact(['gate'], 1)
  assert.match(refused, /D py\/tests\/test_shared\.py/)
  const status = impact(['status'])
  assert.match(status, /needs {3}D py\/tests\/test_shared\.py/)
  assert.match(status, /judgment D py\/tests\/test_uses\.py: test file/)
  git('reset', '--quiet', '--hard')
  git('rm', '--quiet', 'py/tests/test_alone.py')
  impact(['gate'], 1)
  impact(ACK)
  impact(['gate'])
})

test('spacing inside a regular expression is a real change', (t) => {
  const { write, git, impact } = repository(t, {
    ...BASE_FILES,
    'app/src/facts.ts': 'export const DATE_CODE = /date code/i\n',
  })
  write('app/src/facts.ts', 'export const DATE_CODE = /date  code/i\n')
  git('add', '-A')
  assert.match(impact(['gate'], 1), /M app\/src\/facts\.ts/)
})

test('a file Prettier ignores keeps its exact bytes, so reformatting it is a real change', (t) => {
  const { write, git, impact } = repository(t, {
    ...BASE_FILES,
    '.prettierignore': 'app/generated/\n',
    'app/generated/table.ts': 'export const table = [1,2]\n',
  })
  write('app/generated/table.ts', 'export const table = [1, 2]\n')
  git('add', '-A')
  assert.match(impact(['gate'], 1), /M app\/generated\/table\.ts/)
  // The staged ignore rules decide, not an unstaged edit to them.
  write('.prettierignore', '')
  assert.match(impact(['status']), /needs {3}M app\/generated\/table\.ts/)
})

test('an OpenSpec delta is read by the overlap check, while other plan files skip only the search', (t) => {
  const { write, git, impact } = repository(t, {
    ...BASE_FILES,
    'openspec/changes/x/notes.md': '# Notes\n',
    'openspec/changes/x/specs/cap/spec.md': '## ADDED Requirements\n',
    'openspec/changes/archive/old/specs/cap/spec.md': '## ADDED Requirements\n',
  })
  write('openspec/changes/x/notes.md', '# Notes, more\n')
  write('openspec/changes/x/specs/cap/spec.md', '## ADDED Requirements\n\nMore.\n')
  write('openspec/changes/archive/old/specs/cap/spec.md', '## ADDED Requirements\n\nMore.\n')
  git('add', '-A')
  const status = impact(['status'])
  assert.match(status, /judgment M openspec\/changes\/x\/notes\.md: OpenSpec plan/)
  assert.match(
    status,
    /judgment M openspec\/changes\/archive\/old\/specs\/cap\/spec\.md: OpenSpec plan/,
  )
  assert.match(
    status,
    /needs {3}M openspec\/changes\/x\/specs\/cap\/spec\.md \(read by location by tooling\/openspec\/overlap\.mjs/,
  )
})

test('Python whitespace is meaningful, so a re-indent needs analysis', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('py/pkg/rates.py', 'RATE = 2\n\n\ndef rate():\n  return RATE\n')
  git('add', '-A')
  impact(['gate'], 1)
})

test('an unacknowledged change fails the gate with the steps to follow', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 1000\n}\n')
  git('add', '-A')
  const refused = impact(['gate'], 1)
  assert.match(refused, /impact-analysis: this commit needs an impact analysis pass/)
  assert.match(refused, /M app\/src\/price\.ts/)
  for (const step of [
    'pnpm impact report',
    'pnpm impact ack --summary',
    'docs/impact-analysis.md',
  ]) {
    assert.ok(refused.includes(step), step)
  }
  assert.match(refused, /SKIP=impact-analysis/)
})

test('acknowledging needs a report of the same staged content and a real summary', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 1000\n}\n')
  git('add', '-A')
  assert.match(impact(['ack', '--summary', SUMMARY], 1), /Run `pnpm impact report`/)
  impact(['report'])
  assert.match(
    impact(['ack', '--summary', 'done', '--adversarial', ADVERSARIAL], 1),
    /a summary of at least 40 characters/,
  )
  assert.match(
    impact(['ack', '--summary', SUMMARY, '--adversarial', 'too short'], 1),
    /an adversarial pass of at least 40 characters/,
  )
  const placeholder = '<what you checked, what you found and what you fixed>'
  assert.match(impact(['ack', '--summary', placeholder], 1), /Replace the example text/)
  impact(['gate'], 1)
  assert.match(impact(ACK), /acknowledged for 1 staged file/)
  impact(['gate'])
  assert.match(impact(['status']), /Acknowledged: the commit hook will pass/)
})

test('every staged report replaces the last, even one with nothing to analyse', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 1000\n}\n')
  git('add', '-A')
  impact(['report'])
  git('restore', '--staged', 'app/src/price.ts')
  impact(['report'])
  git('add', '-A')
  assert.match(impact(['ack', '--summary', SUMMARY], 1), /Run `pnpm impact report`/)
})

test('editing a file after acknowledging it voids that acknowledgement', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 1000\n}\n')
  write('app/src/cart.ts', BASE_FILES['app/src/cart.ts'].replace('items', 'lines'))
  git('add', '-A')
  impact(['report'])
  impact(ACK)
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 10\n}\n')
  write('py/pkg/rates.py', 'RATE = 3\n\n\ndef rate():\n    return RATE\n')
  git('add', '-A')
  const refused = impact(['gate'], 1)
  assert.match(refused, /app\/src\/price\.ts: changed since it was acknowledged/)
  assert.match(refused, /py\/pkg\/rates\.py: not in the acknowledgement/)
  assert.doesNotMatch(refused, /app\/src\/cart\.ts/)
  const stale = impact(['ack', '--summary', SUMMARY], 1)
  assert.match(stale, /app\/src\/price\.ts: changed since the report/)
})

test('an acknowledgement still covers a commit that stages fewer of its files', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 1000\n}\n')
  write('app/src/cart.ts', BASE_FILES['app/src/cart.ts'].replace('items', 'lines'))
  git('add', '-A')
  impact(['report'])
  impact(ACK)
  git('restore', '--staged', 'app/src/cart.ts')
  impact(['gate'])
})

test('a merge needs analysis only where the result matches neither side', (t) => {
  const { write, git, impact, exec } = repository(t, BASE_FILES)
  git('checkout', '--quiet', '-b', 'topic')
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 1000\n}\n')
  write('py/pkg/rates.py', 'RATE = 3\n\n\ndef rate():\n    return RATE\n')
  write('tools/run.sh', 'echo run\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'topic')
  git('checkout', '--quiet', 'main')
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 10\n}\n')
  git('commit', '--quiet', '-am', 'main')
  exec('git', ['merge', '--no-edit', 'topic'], 1)
  write('app/src/price.ts', 'export function price(cents: number) {\n  return cents / 100\n}\n')
  git('add', '-A')
  git('update-index', '--chmod=+x', 'tools/run.sh')
  const status = impact(['status'])
  assert.match(status, /exempt {2}M py\/pkg\/rates\.py: merge result identical/)
  assert.match(
    status,
    /needs {3}A tools\/run\.sh/,
    'same content with a new mode is not the incoming file',
  )
  assert.match(status, /needs {3}M app\/src\/price\.ts/)
  impact(['gate'], 1)
})

test('a merge that drops a file the merged branch kept is not taken from that branch', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  git('checkout', '--quiet', '-b', 'topic')
  write('app/src/price-copy.ts', BASE_FILES['app/src/price.ts'])
  git('add', '-A')
  git('commit', '--quiet', '-m', 'copy')
  git('checkout', '--quiet', 'main')
  write('docs/guide.md', '# Guide, edited on main\n')
  git('commit', '--quiet', '-am', 'main')
  git('merge', '--quiet', '--no-commit', '--no-ff', 'topic')
  git('rm', '--quiet', 'app/src/price.ts')
  assert.match(impact(['status']), /needs {3}R app\/src\/price-copy\.ts/)
})

test('the report lists importers, references, docs, tests and removed exports', (t) => {
  const { write, git, impact } = repository(t, BASE_FILES)
  write('app/src/price.ts', 'export function cost(cents: number) {\n  return cents / 100\n}\n')
  write('py/pkg/rates.py', 'RATE = 2\n\n\ndef rate():\n    return RATE * 2\n')
  git('add', '-A')
  const report = impact(['report'])
  assert.match(report, /\*\*Removed exports:\*\* `price`/)
  assert.match(report, /Direct importers \(1\):\n- app\/src\/cart\.ts/)
  assert.match(
    report,
    /Importers 2 steps away \(2\):\n- app\/src\/checkout\.ts\n- app\/tests\/cart\.test\.ts/,
  )
  assert.match(report, /- `price`: \d+ lines in \d+ files\n {2}- app\/src\/cart\.ts:1/)
  assert.match(report, /docs\/guide\.md:3/)
  assert.match(report, /Tests that reach it:\n- app\/tests\/cart\.test\.ts/)
  assert.match(report, /Direct importers \(2\):\n- py\/pkg\/registry\.py\n- py\/pkg\/use\.py/)
  assert.match(report, /## Before you acknowledge/)
  const json = JSON.parse(impact(['report', '--json']))
  assert.deepEqual(
    json.files.map((file) => file.path),
    ['app/src/price.ts', 'py/pkg/rates.py'],
  )
})

test('script imports resolve as the compiler does, ignoring comments and strings', (t) => {
  const { impact } = repository(t, {
    'web/package.json': JSON.stringify({ name: '@test/web' }),
    'web/tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '~/*': ['./src/*'] } } }),
    'web/src/shared.ts': 'export const shared = 1\n',
    'web/src/multi.ts': "import {\n  shared,\n} from '~/shared'\n\nexport const multi = shared\n",
    'web/src/barrel.ts': "export * as everything from './shared'\n",
    'web/src/typed-barrel.ts': "export type * as types from './shared'\n",
    'web/src/noted-barrel.ts': "export /* all */ * /* of it */ as noted from './shared'\n",
    'web/src/load.mts':
      "import { createRequire } from 'node:module'\nconst shared = createRequire(import.meta.url)('./shared.ts')\n",
    'web/src/quoted.ts':
      "// import { shared } from './shared'\nexport const code = \"import { shared } from './shared'\"\n",
  })
  const importers = impact(['importers', 'web/src/shared.ts'])
  assert.match(
    importers,
    /Direct \(5\):\n {2}web\/src\/barrel\.ts\n {2}web\/src\/load\.mts\n {2}web\/src\/multi\.ts\n {2}web\/src\/noted-barrel\.ts\n {2}web\/src\/typed-barrel\.ts\n/,
  )
  assert.doesNotMatch(importers, /quoted/)
})

test('importers and refs answer questions about any tracked file or name', (t) => {
  const { impact } = repository(t, BASE_FILES)
  const importers = impact(['importers', 'app/src/price.ts'])
  assert.match(importers, /Direct \(1\):\n {2}app\/src\/cart\.ts/)
  assert.match(
    importers,
    /2 steps away \(2\):\n {2}app\/src\/checkout\.ts\n {2}app\/tests\/cart\.test\.ts/,
  )
  assert.match(impact(['refs', 'total']), /app\/src\/checkout\.ts:1/)
  assert.match(impact(['importers'], 2), /importers needs a repository-relative path/)
  assert.match(impact(['report', '--depth', 'x'], 2), /--depth must be a whole number/)
})

test('the hook runs last, on every commit, judging the whole staged change', () => {
  const config = readFileSync(join(ROOT, '.pre-commit-config.yaml'), 'utf8')
  const hooks = [...config.matchAll(/^\s+- id: (\S+)/gm)].map((match) => match[1])
  assert.equal(hooks.at(-1), 'impact-analysis')
  const entry = config.slice(config.indexOf('- id: impact-analysis'))
  assert.match(entry, /entry: node tooling\/impact-analysis\/cli\.cjs gate\n/)
  assert.match(entry, /always_run: true\n/)
  assert.match(entry, /pass_filenames: false\n/)
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts
  assert.equal(scripts.impact, 'node tooling/impact-analysis/cli.cjs')
})

test('intake test names and support aliases reach the impact report', (t) => {
  const { write, git, impact } = repository(t, {
    'intake-server/package.json': JSON.stringify({
      name: 'intake-server',
      imports: { '#test/*': './tests/*' },
    }),
    'intake-server/src/x.ts': 'export const x=1',
    'intake-server/src/x.integration.test.ts': "import '#test/support/a.ts'",
    'intake-server/tests/support/a.ts': 'export const a=1',
  })
  write('intake-server/src/x.ts', 'export const x=2')
  git('add', '-A')
  assert.match(
    impact(['report']),
    /Tests that reach it:\n- intake-server\/src\/x\.integration\.test\.ts/,
  )
  assert.match(
    impact(['importers', 'intake-server/tests/support/a.ts']),
    /Direct \(1\):\n  intake-server\/src\/x\.integration\.test\.ts/,
  )
})

test('impact report shows staged reading changes and ignores an unstaged replacement', (t) => {
  const { write, git, impact } = repository(t, {
    // Without the repository's exceptions, which name guides this fixture lacks.
    'tooling/docs/policy.json': JSON.stringify({
      ...JSON.parse(readFileSync(join(ROOT, 'tooling/docs/policy.json'), 'utf8')),
      exceptions: {},
    }),
    'AGENTS.md': '# Rules\n\n## Required reading\n\n- **Always** [Guide](README.md)\n',
    'README.md': '# Guide\n',
  })
  write('README.md', '# Guide\n\nTwo words\n')
  git('add', 'README.md')
  write('README.md', '# Unstaged\n')
  const report = JSON.parse(impact(['report', '--json']))
  assert.equal(report.documentation.guides.find((g) => g.path === 'README.md').delta, 2)
  assert.equal(report.documentation.routes.find((r) => r.path === 'frontend').delta, 2)
})
