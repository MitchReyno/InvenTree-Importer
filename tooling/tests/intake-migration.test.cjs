const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { test } = require('node:test')
const { move, rewrite } = require('../test-placement/intake-move.cjs')
const { wrap } = require('../test-placement/intake-wrap.cjs')

const row = { from: 'tests/unit/local/a/a.test.ts', to: 'src/a/a.test.ts', kind: 'unit' }
const code = `import test from 'node:test'
import { value } from '../../../support/value.ts'
test('same case', () => { if (value !== 1) throw Error() })
`

test('move preserves imports, relative assets, active references and selected cases through wrap', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-move-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  function write(file, text) {
    const target = path.join(root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  const run = (command, ...args) =>
    execFileSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    })
  write('intake-server/' + row.from, code)
  write('intake-server/tests/support/value.ts', 'export const value=1')
  write(
    'intake-server/package.json',
    JSON.stringify({
      type: 'module',
      imports: { '#test/*': './tests/*' },
      scripts: { test: "node --test 'tests/*/local/**/*.test.ts'" },
    }),
  )
  write('guide.md', row.from)
  write('openspec/changes/archive/x/guide.md', row.from)
  run('git', 'init', '-q')
  run('git', 'add', '.')
  const cases = (file) =>
    run(process.execPath, '--test', '--test-reporter=tap', 'intake-server/' + file).match(
      /ok \d+ - same case/g,
    )
  const before = cases(row.from)
  assert.equal(before.length, 1)
  assert.throws(() => move(root, [row, row]), /Duplicate source/)
  assert.throws(
    () => move(root, [row, { ...row, from: 'tests/b.test.ts' }]),
    /Duplicate destination/,
  )
  assert.throws(() => move(root, [{ ...row, to: 'src/../../a.test.ts' }]), /Invalid test path/)
  assert.deepEqual(move(root, [row]), [])
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
  assert.equal(read('guide.md'), row.to)
  assert.equal(read('openspec/changes/archive/x/guide.md'), row.from)
  assert.match(read('intake-server/package.json'), /src\/\*\*\//)
  const file = 'intake-server/' + row.to
  assert.match(read(file), /#test\/support/)
  assert.deepEqual(cases(row.to), before)
  const wrapped = await wrap(read(file), row.to)
  assert.match(wrapped, /import \{ describe, test \}/)
  write(file, wrapped)
  assert.deepEqual(cases(row.to), before)
})

test('move distinguishes smoke imports, computed paths and unresolved expressions', () => {
  const warnings = []
  const result = rewrite(
    code +
      "new URL('../../../fixtures/a', import.meta.url); join(__dirname, '../../..'); new URL(name, import.meta.url)",
    { ...row, to: 'tests/agents/a.test.ts', smoke: true },
    warnings,
  )
  assert.match(result, /from '\.\.\/support/)
  assert.match(result, /\.\.\/fixtures\/a/)
  assert.match(result, /join\(__dirname, '\.\.'/)
  assert.equal(warnings.length, 1)
})

test('wrap reports exports, top-level await and local describe bindings', async () => {
  for (const statement of ['export const value=1', 'await run()', 'function describe() {}']) {
    assert.equal(await wrap(code + statement, row.to), null)
  }
})

test('the renamed suites cover the old tiers and no active reference names a moved file', () => {
  const root = path.resolve(__dirname, '../..')
  const table = require('../test-placement/intake-classification.json')
  const old = new Set(table.map((x) => x.from))
  const retired = new Set(table.map(({ from }) => path.basename(from)))
  for (const { to } of table) retired.delete(path.basename(to))
  function stale(file, text) {
    if (
      file.endsWith('.md') &&
      (file.startsWith('intake-server/') || file.startsWith('tooling/deployment/'))
    ) {
      const names = text.match(/[\w.-]+\.test\.ts/g) ?? []
      const missing = names.filter((name) => retired.has(name))
      if (missing.length) return missing
    }
    if (file === 'tooling/test-placement/intake-classification.json') {
      text = JSON.stringify(JSON.parse(text).map(({ from, ...rest }) => rest))
    }
    return (text.match(/tests\/[\w./-]+?\.test\.ts/g) ?? []).filter((name) => old.has(name))
  }
  const file = 'tooling/test-placement/intake-classification.json'
  const from = table[0].from
  assert.deepEqual(stale(file, JSON.stringify([{ from }])), [])
  assert.deepEqual(stale(file, JSON.stringify([{ from, to: from }])), [from])
  assert.deepEqual(stale('guide.md', from), [from])
  const [removed] = retired
  assert.deepEqual(stale('tooling/deployment/README.md', removed), [removed])
  for (const name of execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split('\n')) {
    if (name.startsWith('openspec/changes/archive/') || !fs.existsSync(path.join(root, name))) {
      continue
    }
    const bytes = fs.readFileSync(path.join(root, name))
    if (bytes.includes('.test.ts') && !bytes.includes(0)) {
      assert.deepEqual(stale(name, bytes.toString()), [], name)
    }
  }
  const list = (suite) =>
    execFileSync(process.execPath, ['scripts/run-media-pg.cjs', '--list', suite], {
      cwd: path.join(root, 'intake-server'),
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
  const pg = list('all-pg')
  const processes = list('all-process')
  assert.deepEqual(
    pg.sort(),
    table
      .filter((x) => x.from.includes('/pg/'))
      .map((x) => x.to)
      .sort(),
  )
  assert.equal(new Set([...pg, ...processes]).size, pg.length + processes.length)
  for (const row of table.filter((x) => /\/(process|serial)\//.test(x.from))) {
    assert.ok(processes.includes(row.to), row.to)
  }
})
