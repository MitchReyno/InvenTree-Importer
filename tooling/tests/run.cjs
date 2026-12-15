'use strict'

// `pnpm test:tooling`: every tooling test, except those CI runs in a step of their own because
// they need a tool installed later or already have one. tooling-suite.test.mjs checks that each
// file runs exactly once in CI.

const { spawn, spawnSync } = require('node:child_process')
const { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync } = require('node:fs')
const { availableParallelism, tmpdir } = require('node:os')
const { basename, join, relative } = require('node:path')

const TESTS = __dirname

// File: the root script whose CI step runs it instead.
const OWN_STEP = {
  'formatting.test.mjs': 'test:formatting',
  'known-issues.test.cjs': 'test:known-issues',
  'openspec-overlap.test.mjs': 'test:openspec',
  'readability.test.mjs': 'test:readability',
  'unused-code.test.mjs': 'test:unused',
}

function toolingTests() {
  return readdirSync(TESTS)
    .filter((name) => /\.test\.(?:cjs|mjs)$/.test(name))
    .sort()
}

function suiteFiles() {
  return toolingTests().filter((name) => !(name in OWN_STEP))
}

/**
 * The longest one file may run before it is killed. The slowest takes about 30 s alone and the
 * whole suite about 80 s, so only a file that hangs reaches this.
 */
const FILE_TIMEOUT_MS = 5 * 60_000

/** The process group of each file that is running. */
const running = new Set()

/** How long listing the processes may take before the kill goes on without it. */
const PROCESS_LIST_MS = 5000

/** Every live descendant of `pid` that its chain of parents still links to it. */
function descendants(pid) {
  const listed = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], {
    encoding: 'utf8',
    timeout: PROCESS_LIST_MS,
  })
  const childrenOf = new Map()
  for (const line of (listed.stdout ?? '').split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number)
    if (child) {
      childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), child])
    }
  }
  const found = []
  const queue = [pid]
  while (queue.length > 0) {
    const children = childrenOf.get(queue.shift()) ?? []
    found.push(...children)
    queue.push(...children)
  }
  return found
}

function kill(pid) {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* Already gone. */
  }
}

/** Kills a file's process group, and the children that left the group for one of their own. */
function killFile(pid) {
  const detached = descendants(pid)
  kill(-pid)
  for (const child of detached) {
    kill(child)
  }
}

function killRunningFiles() {
  for (const pid of running) {
    killFile(pid)
  }
}

function shown(file) {
  return relative(process.cwd(), file)
}

/** Runs one file in a process group of its own; resolves how it ended, with what it printed. */
function runFile(file, { args, env, outputDirectory, timeoutMs }) {
  const outputPath = join(outputDirectory, `${basename(file)}.log`)
  // A file rather than a pipe: a child the test leaves behind can't hold the runner's read open.
  const output = openSync(outputPath, 'w')
  const child = spawn(process.execPath, ['--test', ...args, file], {
    detached: true,
    env,
    stdio: ['ignore', output, output],
  })
  closeSync(output)
  return new Promise((resolve) => {
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      killFile(child.pid)
    }, timeoutMs)
    const finish = (status) => {
      clearTimeout(timer)
      running.delete(child.pid)
      resolve({ file, status, timedOut, output: readFileSync(outputPath, 'utf8') })
    }
    child.once('error', () => finish(1))
    child.once('exit', (status) => finish(status ?? 1))
    if (child.pid !== undefined) {
      running.add(child.pid)
    }
  })
}

/**
 * Runs each file under `node --test`, several at a time, printing a file's output when it ends.
 * A file still running after `timeoutMs` is killed with the processes it started and counts as
 * failed. Resolves the files that failed and, among them, those that timed out.
 */
async function runSuite(
  files,
  {
    args = [],
    concurrency = Math.max(1, availableParallelism() - 1),
    env = process.env,
    timeoutMs = FILE_TIMEOUT_MS,
    write = (text) => process.stdout.write(text),
  } = {},
) {
  const outputDirectory = mkdtempSync(join(tmpdir(), 'tooling-tests-'))
  const queue = [...files]
  const failed = []
  const timedOut = []

  async function worker() {
    while (queue.length > 0) {
      const result = await runFile(queue.shift(), { args, env, outputDirectory, timeoutMs })
      write(result.output)
      if (result.timedOut) {
        timedOut.push(result.file)
        write(`✖ ${shown(result.file)} was killed: still running after ${timeoutMs / 1000} s\n`)
      }
      if (result.timedOut || result.status !== 0) {
        failed.push(result.file)
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: concurrency }, worker))
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true })
  }
  write(`\ntooling tests: ${files.length} files, ${failed.length} failed\n`)
  for (const file of failed) {
    write(`✖ ${shown(file)}${timedOut.includes(file) ? ' (timed out)' : ''}\n`)
  }
  return { failed, timedOut }
}

module.exports = { OWN_STEP, runSuite, suiteFiles, toolingTests }

if (require.main === module) {
  // The files lead their own process groups, so a signal to the runner's group doesn't reach them.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      killRunningFiles()
      process.exit(1)
    })
  }
  const files = suiteFiles().map((name) => join(TESTS, name))
  runSuite(files, { args: process.argv.slice(2) }).then(({ failed }) => {
    process.exitCode = failed.length > 0 ? 1 : 0
  })
}
