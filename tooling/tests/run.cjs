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

/** How long listing the processes may take before the kill goes on without it. */
const PROCESS_LIST_MS = 5000

/** How many times a kill looks for groups started since its last look. */
const MAX_GROUP_SCANS = 10

/** Every process, as its ID, its parent's and its process group's. */
function listProcesses() {
  const listed = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], {
    encoding: 'utf8',
    timeout: PROCESS_LIST_MS,
  })
  return (listed.stdout ?? '')
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter((ids) => ids.length === 3 && ids.every((id) => Number.isInteger(id) && id > 0))
    .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }))
}

/**
 * The groups of every process in `owned` and of every descendant of one, as the parent links
 * show them. The runner's own group is never one of them.
 */
function groupsReachedFrom(owned, processes) {
  const childrenOf = new Map()
  for (const entry of processes) {
    childrenOf.set(entry.ppid, [...(childrenOf.get(entry.ppid) ?? []), entry])
  }
  const reached = new Set(owned)
  const queue = processes.filter((entry) => owned.has(entry.pgid))
  while (queue.length > 0) {
    for (const child of childrenOf.get(queue.shift().pid) ?? []) {
      reached.add(child.pgid)
      queue.push(child)
    }
  }
  const runner = processes.find((entry) => entry.pid === process.pid)
  reached.delete(runner?.pgid)
  return reached
}

function signalGroup(group, signal) {
  try {
    process.kill(-group, signal)
  } catch {
    /* Already gone. */
  }
}

/**
 * Kills a file's process group and every group its descendants started. Each group is stopped
 * first, so none can start another between the look that finds it and the kill.
 */
function killFile(group) {
  const owned = new Set([group])
  signalGroup(group, 'SIGSTOP')
  // TODO(#890): a child changing group as it is stopped can be missed by the last scan.
  for (let scan = 0; scan < MAX_GROUP_SCANS; scan++) {
    const reached = groupsReachedFrom(owned, listProcesses())
    const started = [...reached].filter((found) => !owned.has(found))
    if (started.length === 0) {
      break
    }
    for (const found of started) {
      owned.add(found)
      signalGroup(found, 'SIGSTOP')
    }
  }
  for (const found of owned) {
    signalGroup(found, 'SIGKILL')
  }
}

function shown(file) {
  return relative(process.cwd(), file)
}

/** Runs one file in a process group of its own; resolves how it ended, with what it printed. */
function runFile(file, { args, env, outputDirectory, running, timeoutMs }) {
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
 * failed. When `cancel` aborts, the running files are killed and no other file starts. Resolves
 * the files that failed and, among them, those that timed out.
 */
async function runSuite(
  files,
  {
    args = [],
    cancel,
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
  /** The process group of each file that is running. */
  const running = new Set()

  cancel?.addEventListener('abort', () => {
    // TODO(#891): the kills are synchronous, so a second signal waits for them.
    for (const group of running) {
      killFile(group)
    }
  })

  async function worker() {
    while (queue.length > 0 && !cancel?.aborted) {
      const file = queue.shift()
      const result = await runFile(file, { args, env, outputDirectory, running, timeoutMs })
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
  const cancelled = cancel?.aborted ?? false
  const ran = files.length - queue.length
  write(`\ntooling tests: ${ran} of ${files.length} files ran, ${failed.length} failed\n`)
  for (const file of failed) {
    write(`✖ ${shown(file)}${timedOut.includes(file) ? ' (timed out)' : ''}\n`)
  }
  if (cancelled) {
    write('cancelled: the running files were killed\n')
  }
  return { cancelled, failed, timedOut }
}

/** Runs the files as the command does: a first signal cancels the run, a second exits at once. */
async function runCommand(files, args) {
  const cancel = new AbortController()
  // The files lead their own process groups, so a signal to the runner's group doesn't reach them.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      if (cancel.signal.aborted) {
        process.exit(1)
      }
      cancel.abort()
    })
  }
  const { cancelled, failed } = await runSuite(files, { args, cancel: cancel.signal })
  process.exitCode = cancelled || failed.length > 0 ? 1 : 0
}

module.exports = { OWN_STEP, runCommand, runSuite, suiteFiles, toolingTests }

if (require.main === module) {
  const files = suiteFiles().map((name) => join(TESTS, name))
  void runCommand(files, process.argv.slice(2))
}
