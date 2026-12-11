import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { OWN_STEP, suiteFiles, toolingTests } = require('./run.cjs')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
const workflowDirectory = join(root, '.github/workflows')
const workflows = readdirSync(workflowDirectory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => readFileSync(join(workflowDirectory, name), 'utf8'))
  .join('\n')

function workflowRuns(command) {
  const pattern = new RegExp(
    `run: .*\\b${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`,
    'gm',
  )
  return workflows.match(pattern)?.length ?? 0
}

test('test:tooling runs the suite runner', () => {
  assert.equal(scripts['test:tooling'], 'node tooling/tests/run.cjs')
})

test('CI runs test:tooling once', () => {
  assert.equal(workflowRuns('pnpm test:tooling'), 1)
})

test('every tooling test is in the suite or has its own CI step, never both', () => {
  const suite = new Set(suiteFiles())
  for (const name of toolingTests()) {
    const script = OWN_STEP[name]
    if (!script) {
      assert.ok(suite.has(name), name)
      continue
    }
    assert.ok(!suite.has(name), `${name} runs in the suite and in ${script}`)
    assert.match(
      scripts[script] ?? '',
      new RegExp(`tooling/tests/${name.replaceAll('.', '\\.')}`),
      `${script} must run ${name}`,
    )
    const direct = workflowRuns(`tooling/tests/${name}`)
    assert.equal(
      workflowRuns(`pnpm ${script}`) + direct,
      1,
      `${name} must run in exactly one CI step`,
    )
  }
})

test('no suite file also runs in a CI step of its own', () => {
  for (const name of suiteFiles()) {
    assert.equal(workflowRuns(`tooling/tests/${name}`), 0, name)
  }
  assert.equal(workflowRuns('pnpm test:dev'), 0, 'test:dev is a local alias; CI runs test:tooling')
})

test('every own-step entry names a tooling test that exists', () => {
  const files = new Set(toolingTests())
  for (const name of Object.keys(OWN_STEP)) {
    assert.ok(files.has(name), name)
  }
})

// Every file named like a test, at any depth, so one the runner's flat scan would skip fails here.
function testLikeFiles(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = `${prefix}${entry.name}`
    if (entry.isDirectory()) {
      return entry.name === 'node_modules'
        ? []
        : testLikeFiles(join(directory, entry.name), `${name}/`)
    }
    return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name) ? [name] : []
  })
}

test('every test-like file in tooling/tests is one the runner sees', () => {
  const seen = new Set(toolingTests())
  const missed = testLikeFiles(join(root, 'tooling/tests')).filter((name) => !seen.has(name))
  assert.deepEqual(
    missed,
    [],
    'name tooling tests *.test.cjs or *.test.mjs, directly in tooling/tests',
  )
})
