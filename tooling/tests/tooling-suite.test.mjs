import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { OWN_STEP, runSuite, suiteFiles, toolingTests } = require('./run.cjs')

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

// Hangs after starting a child in a process group of its own, as a test's detached server would be.
const HUNG_FILE = `
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
  detached: true,
  stdio: 'ignore',
})
writeFileSync(process.env.HUNG_PIDS, JSON.stringify([process.pid, child.pid]))
require('node:test')('never ends', () => new Promise(() => setInterval(() => {}, 1000)))
`

function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('a hung file is killed with what it started and named, and the run fails', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'tooling-suite-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const passes = join(directory, 'passes.test.cjs')
  const fails = join(directory, 'fails.test.cjs')
  const hangs = join(directory, 'hangs.test.cjs')
  const pids = join(directory, 'pids.json')
  writeFileSync(passes, "require('node:test')('a passing case', () => {})\n")
  writeFileSync(
    fails,
    "require('node:test')('a failing case', () => require('node:assert').fail())\n",
  )
  writeFileSync(hangs, HUNG_FILE)
  const env = { ...process.env, HUNG_PIDS: pids }
  // Set by the runner this test runs under; a nested runner that sees it runs no files.
  delete env.NODE_TEST_CONTEXT
  let printed = ''

  const { failed, timedOut } = await runSuite([fails, hangs, passes], {
    concurrency: 3,
    env,
    timeoutMs: 5000,
    write: (text) => {
      printed += text
    },
  })

  assert.deepEqual(timedOut, [hangs])
  assert.deepEqual([...failed].sort(), [fails, hangs])
  assert.match(printed, /✔ a passing case/)
  assert.match(printed, /hangs\.test\.cjs was killed: still running after 5 s/)
  assert.match(printed, /3 files, 2 failed/)
  const started = JSON.parse(readFileSync(pids, 'utf8'))
  assert.equal(started.length, 2)
  const deadline = Date.now() + 5000
  while (started.some(isRunning)) {
    assert.ok(Date.now() < deadline, `still running: ${started.filter(isRunning)}`)
    await delay(25)
  }
})
