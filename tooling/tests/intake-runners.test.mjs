import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { caseSelector, findTest } from '../../intake-server/tests/qualification/decoder-selector.ts'

const root = resolve(import.meta.dirname, '../..')
const read = (file) => readFileSync(join(root, file), 'utf8')
const smoke = 'tooling/deployment/tests/dispatch/smoke.sh'
const contention = 'intake-server/tests/qualification/host-decoder-contention.ts'
const deep = '.github/workflows/deep.yml'
const media = 'intake-server/scripts/run-media-pg.cjs'
const services = 'intake-server/scripts/dev-services.cjs'
const launcher = 'intake-server/scripts/run-test-files.cjs'
const { parseArguments } = createRequire(import.meta.url)(join(root, launcher))

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'intake-selector-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function run(file, pattern) {
  return execFileSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '--test-name-pattern=' + pattern, file],
    { env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' },
  )
}

test('the smoke import probe loads the module without entering a case', (t) => {
  const file = join(scratch(t), 'probe.mjs')
  writeFileSync(
    file,
    "import {test} from 'node:test';console.log('module loaded');test('case',()=>console.log('entered case'))",
  )
  const output = run(file, '(?!)')
  assert.match(output, /module loaded/)
  assert.doesNotMatch(output, /entered case/)
  assert.match(read(smoke), /test-kit:\/app\/intake-server\/node_modules\/@invimport\/test-kit:ro/)
})

function caseNames(file) {
  const source = ts.createSourceFile(
    file,
    read('intake-server/' + file),
    ts.ScriptTarget.Latest,
    true,
  )
  const names = []
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText() === 'test' &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      names.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return names
}

function selects(file, pattern, expected) {
  const names = caseNames(file)
  const regex = new RegExp(pattern)
  assert.equal(regex.test('outer'), false)
  for (const prefix of ['', 'outer ', 'outer nested ']) {
    assert.deepEqual(
      names.filter((name) => regex.test(prefix + name)),
      [expected],
    )
  }
}

test('every fixed smoke selector matches its expected case with and without a suite', () => {
  const script = read(smoke)
  const names = Object.fromEntries(
    [...script.matchAll(/local (\w+_case)='([^']+)'/g)]
      .reverse()
      .map(([, key, value]) => [key, value]),
  )
  const matches = [...script.matchAll(/--test-name-pattern='([^']+)' (\S+\.test\.ts)/g)]
  assert.equal(matches.length, 6)
  for (const [line, pattern, file] of matches) {
    const next = script.slice(script.indexOf(line) + line.length).split('\n')[1]
    const variable = next.match(/\$(\w+_case)/)?.[1]
    const expected = variable
      ? names[variable]
      : 'the session worker runs a synthetic session, waits for an answer and resumes with it'
    selects(file, pattern, expected)
  }
})

test('contention resolves each checkout and runs exactly one case with and without suites', (t) => {
  const pairs = [...read(contention).matchAll(/stem: '([^']+)',\s+name: '([^']+)'/g)]
  assert.equal(pairs.length, 2)
  for (const [, stem, name] of pairs) {
    const pattern = caseSelector(name)
    selects(findTest(root, stem), pattern, name)
    for (const wrapped of [true, false]) {
      const checkout = scratch(t)
      const directory = join(
        checkout,
        'intake-server',
        wrapped ? 'src/media' : 'tests/functional/pg/media',
      )
      mkdirSync(directory, { recursive: true })
      const file = join(directory, stem + (wrapped ? '.functional' : '') + '.test.ts')
      const body =
        'test(' +
        JSON.stringify(name) +
        ",()=>console.log('chosen'));test('unrelated',()=>console.log('wrong'))"
      writeFileSync(
        file,
        "import {test,describe} from 'node:test';" +
          (wrapped ? "describe('outer',()=>{" + body + '})' : body),
      )
      const output = run(join(checkout, 'intake-server', findTest(checkout, stem)), pattern)
      assert.equal(output.match(/chosen/g)?.length, 1)
      assert.doesNotMatch(output, /wrong/)
    }
  }
})

/** The options the deep workflow's command gives the launcher for one matrix entry. */
function deepOptions(source, timeout) {
  const command = source.match(/node scripts\/run-test-files\.cjs [^\n]+/)[0]
  const args = execFileSync('bash', ['-c', 'node() { printf "%s\\n" "$@"; }; ' + command], {
    encoding: 'utf8',
    env: { CASE_TIMEOUT: timeout, FILE: 'sample.test.ts' },
  })
    .trim()
    .split('\n')
  assert.equal(args[0], 'scripts/run-test-files.cjs')
  return parseArguments(args.slice(1))
}

test('every intake runner has a deadline decision and Deep keeps the fast timeout only on moved harnesses', () => {
  const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
  const runners = paths
    .filter(
      (file) =>
        /\.(?:[cm]?js|ts|sh|ya?ml)$/.test(file) &&
        !file.includes('.test.') &&
        !file.startsWith('openspec/') &&
        // Reads the package scripts to check them; it starts no runner.
        file !== 'tooling/test-placement/node-collection.cjs' &&
        existsSync(join(root, file)),
    )
    .filter((file) => {
      const code = read(file).replace(/--test tooling\/tests\/[^\n]+/g, '')
      return (
        /['"\s]--test(?:['"\s]|$)/.test(code) &&
        (/intake-server|@invimport\/intake-server/.test(code) || file.startsWith('intake-server/'))
      )
    })
  assert.deepEqual(
    runners.sort(),
    [launcher, smoke, 'tooling/deployment/tests/dispatch/live-tools.sh'].sort(),
  )
  // The launcher's default is the 60-second case deadline; these callers leave it in place.
  assert.equal(parseArguments(['sample.test.ts']).timeoutMs, 60_000)
  for (const caller of [media, services]) {
    assert.match(read(caller), /run-test-files\.cjs/, caller)
    assert.doesNotMatch(read(caller), /--timeout=/, caller)
  }
  assert.match(read(contention), /'--timeout=none'/)
  const workflow = read(deep)
  const entries = [...workflow.matchAll(/- file: (\S+\.test\.ts)(?:\s+timeout: (\d+))?/g)]
  assert.equal(entries.length, 7)
  for (const [, file, timeout] of entries) {
    assert.ok(existsSync(join(root, 'intake-server', file)), file + ' is missing')
    const moved = file.endsWith('/child-differential.functional.test.ts')
    assert.equal(timeout, moved ? '60000' : undefined)
    const options = deepOptions(workflow, timeout ?? '')
    assert.equal(options.timeoutMs, moved ? 60_000 : null)
    assert.deepEqual(options.files, ['sample.test.ts'])
    assert.equal(options.sweep, true)
  }
  assert.throws(() => deepOptions(workflow.replace('--timeout=', '--dropped='), '60000'))
})
