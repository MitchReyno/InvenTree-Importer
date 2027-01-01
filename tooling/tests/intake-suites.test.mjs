import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { ESLint } from 'eslint'

const { keptOnNodeTest } = createRequire(import.meta.url)('../test-placement/node-projects.cjs')

const root = resolve(import.meta.dirname, '../..')
// A functional file must start a process, so each probe does.
const imports =
  "import {describe,test} from 'node:test';import cp from 'node:child_process';" +
  "cp.spawnSync(process.execPath,['-e','']);"
const bare = "test('outside',()=>{})"
const wrapped = "describe('owner',()=>{test('inside',()=>{})})"
const scripts = JSON.parse(readFileSync(join(root, 'intake-server/package.json'), 'utf8')).scripts

for (const [label, source] of Object.entries({
  direct: imports + bare,
  dynamic: imports + "const {test:late}=await import('node:test');late('outside',()=>{})",
  helper: imports + "import {register} from './helper.ts';register()",
  wrapped: imports + wrapped,
})) {
  // The mounted script is the one on the built-in runner, which is the suite reporter's.
  test('suite reporter checks ' + label + ' through a real intake script', (t) => {
    const base = mkdtempSync(join(tmpdir(), 'intake-suites-'))
    t.after(() => rmSync(base, { recursive: true, force: true }))
    const cwd = join(base, 'intake-server')
    mkdirSync(join(cwd, 'tests/agents'), { recursive: true })
    mkdirSync(join(cwd, 'tests/support'), { recursive: true })
    writeFileSync(join(cwd, 'tests/support/global-setup.ts'), '')
    // The script preloads this file; the stand-in package has no logger to quieten.
    writeFileSync(join(cwd, 'tests/support/quiet-logs.ts'), '')
    symlinkSync(join(root, 'tooling'), join(base, 'tooling'), 'dir')
    symlinkSync(join(root, 'intake-server/node_modules'), join(cwd, 'node_modules'), 'dir')
    writeFileSync(join(cwd, 'package.json'), '{"type":"module"}')
    // The script names its files, so each must exist: one holds the probe, the rest pass.
    const [probe, ...others] = keptOnNodeTest('intake-server')
    writeFileSync(join(cwd, probe), source)
    for (const other of others) {
      writeFileSync(join(cwd, other), imports + wrapped)
    }
    writeFileSync(
      join(cwd, 'tests/agents/helper.ts'),
      imports + 'export function register(){' + bare + '}',
    )
    const env = {
      ...process.env,
      PATH: join(cwd, 'node_modules/.bin') + ':' + process.env.PATH,
      INTAKE_TEST_JUNIT: join(base, 'out.xml'),
      INTAKE_TEST_INVENTORY: join(base, 'inventory.jsonl'),
    }
    delete env.NODE_TEST_CONTEXT
    const result = spawnSync('sh', ['-c', scripts['test:functional:mounted']], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, label === 'wrapped' ? 0 : 1, result.stdout + result.stderr)
    if (label !== 'wrapped') {
      assert.ok(
        [probe, 'helper.ts'].some((file) => result.stderr.includes(file)),
        result.stderr,
      )
    }
    if (label !== 'wrapped') {
      assert.match(result.stderr, /outside/)
    }
    assert.match(readFileSync(env.INTAKE_TEST_JUNIT + '.mounted', 'utf8'), /testcase/)
    assert.match(readFileSync(env.INTAKE_TEST_INVENTORY + '.mounted', 'utf8'), /inside|outside/)
  })
}

test('intake lint checks the suite and case bindings', async () => {
  const eslint = new ESLint({ cwd: root })
  async function lint(code) {
    const [result] = await eslint.lintText(code, { filePath: 'intake-server/src/x.test.ts' })
    assert.equal(result.fatalErrorCount, 0, code)
    return result.messages.filter((m) => m.ruleId === 'intake/suites')
  }
  for (const source of [
    imports + bare,
    imports + "test.test('x',()=>{})",
    imports + 'const check=test',
    imports + 'register(test)',
    "import {test as check} from 'node:test'",
    "import runner from 'node:test'",
    "import * as runner from 'node:test'",
    "import('node:test')",
    "require('node:test')",
    'function describe(){}',
    'function local(test){}',
    "import {test} from 'node:test'; const describe=()=>{};describe('x',()=>{" + bare + '})',
  ]) {
    assert.ok((await lint(source)).length, source)
  }
  for (const source of [
    imports + wrapped,
    imports + "describe('owner',()=>{for(const n of [1,2])test.skip(String(n),()=>{})})",
    imports + "describe('owner',()=>{test('case',async t=>{await t.test('sub',()=>{})})})",
    "import {suite,it} from 'node:test';suite('x',()=>{it.todo('later')})",
  ]) {
    assert.deepEqual(await lint(source), [], source)
  }

  // The same rule for a file on Vitest.
  const vitest = "import {describe,test,vi} from 'vitest';"
  for (const source of [
    vitest + bare,
    vitest + 'const check=test',
    "import {test as check} from 'vitest'",
    "import * as runner from 'vitest'",
    "import('vitest')",
    "import {test} from 'vitest'; const describe=()=>{};describe('x',()=>{" + bare + '})',
    "import {describe} from 'vitest';import {test} from 'node:test';describe('x',()=>{})",
  ]) {
    assert.ok((await lint(source)).length, source)
  }
  for (const source of [
    vitest + wrapped,
    vitest + "describe('owner',()=>{test.skip('n',()=>{vi.useFakeTimers()})})",
    "import {beforeAll,describe,it} from 'vitest';describe('x',()=>{beforeAll(()=>{});it.todo('later')})",
  ]) {
    assert.deepEqual(await lint(source), [], source)
  }
})
