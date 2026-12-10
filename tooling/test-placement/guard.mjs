// Runtime placement guard for unit and policy tests. See TESTING.md, "Placement".
//
// Loaded with `--import` by node:test package scripts and as a Vitest setup file. In a guarded
// file it blocks every call that starts a process, a worker, a socket or a filesystem write,
// whatever path the call takes. A blocked call is recorded before it throws, so the file still
// fails when the code under test catches the error.
import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import workerThreads from 'node:worker_threads'

import allow from './allow.cjs'

export const CAPABILITIES = allow.CAPABILITIES

const GUARD_STATE = Symbol.for('invimport.testPlacementGuard')

const NODE_TEST_GUARDED = /[\\/]tests[\\/](?:unit|policy)[\\/]/
const VITEST_GUARDED = /\.(?:dom\.|policy\.)?test\.ts$/

const PROCESS_CALLS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']

const FS_WRITE_CALLS = [
  'appendFile',
  'chmod',
  'chown',
  'copyFile',
  'cp',
  'createWriteStream',
  'link',
  'lchmod',
  'lchown',
  'lutimes',
  'mkdir',
  'mkdtemp',
  'mkdtempDisposable',
  'rename',
  'rm',
  'rmdir',
  'symlink',
  'truncate',
  'unlink',
  'utimes',
  'writeFile',
  'writev',
]

const PROMISE_WRITE_CALLS = FS_WRITE_CALLS.filter(
  (name) => name !== 'createWriteStream' && name !== 'writev',
)

const READ_ONLY_FLAGS = new Set(['r', 'rs', 'sr'])

/** Reads the `test-placement-allow` comments in a file's header; a malformed one throws. */
export function allowedCapabilities(source) {
  const { allowances, problems } = allow.headerAllowances(source)
  if (problems.length > 0) {
    throw new Error(problems.join('\n'))
  }
  return new Map(allowances.map(({ capability, reason }) => [capability, reason]))
}

/** Whether a node:test file path is one the guard owns. */
export function isGuardedNodeTestFile(file) {
  return NODE_TEST_GUARDED.test(file)
}

/** Whether a Vitest file path is one the guard owns, for projects that guard by name. */
export function isGuardedVitestFile(file) {
  return VITEST_GUARDED.test(file)
}

function opensForWrite(flags) {
  if (flags === undefined || flags === null) {
    return false
  }
  if (typeof flags === 'number') {
    return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0
  }
  return !READ_ONLY_FLAGS.has(String(flags))
}

function createState() {
  return {
    installed: false,
    active: false,
    file: null,
    allowed: new Map(),
    violations: [],
    fileViolations: [],
    originalReadFileSync: fs.readFileSync,
  }
}

function guardState() {
  globalThis[GUARD_STATE] ??= createState()
  return globalThis[GUARD_STATE]
}

// The runners' own toolchain transforms files with workers and writes caches. A call is the
// toolchain's when its nearest caller outside Node's internals and this file is in one of these.
const TOOLCHAIN_FRAME =
  /[\\/]node_modules[\\/](?:esbuild|tsx|get-tsconfig|vitest|@vitest[\\/][^\\/]+|vite|tinypool)[\\/]/
const GUARD_FILE = new URL(import.meta.url).pathname

function nearestCaller() {
  const frames = new Error().stack.split('\n').slice(1)
  for (const frame of frames) {
    const internal =
      frame.includes('(node:') || frame.includes('at node:') || frame.includes('<anonymous>')
    if (internal || frame.includes(GUARD_FILE)) {
      continue
    }
    return frame
  }
  return ''
}

function block(state, capability, call) {
  if (!state.active || state.allowed.has(capability)) {
    return
  }
  if (TOOLCHAIN_FRAME.test(nearestCaller())) {
    return
  }
  const message = `test_placement_guard: ${capability} in ${state.file} (${call})`
  state.violations.push(message)
  state.fileViolations.push(message)
  const error = new Error(message)
  error.code = 'TEST_PLACEMENT_GUARD'
  throw error
}

function wrap(target, name, capability, label, shouldBlock = () => true) {
  const original = target[name]
  if (typeof original !== 'function') {
    return
  }
  const state = guardState()
  const guarded = function (...args) {
    if (shouldBlock(args)) {
      block(state, capability, label)
    }
    return Reflect.apply(original, this, args)
  }
  const descriptors = Object.getOwnPropertyDescriptors(original)
  delete descriptors[promisify.custom]
  Object.defineProperties(guarded, descriptors)
  // `exec` and `execFile` carry their own promisified form, which would skip the wrapper.
  const promisified = original[promisify.custom]
  if (typeof promisified === 'function') {
    Object.defineProperty(guarded, promisify.custom, {
      value: function (...args) {
        if (shouldBlock(args)) {
          block(state, capability, `${label} (promisified)`)
        }
        return Reflect.apply(promisified, this, args)
      },
    })
  }
  target[name] = guarded
}

function installPatches() {
  for (const name of PROCESS_CALLS) {
    wrap(childProcess, name, 'process', `child_process.${name}`)
  }

  const OriginalWorker = workerThreads.Worker
  const state = guardState()
  workerThreads.Worker = class GuardedWorker extends OriginalWorker {
    constructor(...args) {
      block(state, 'process', 'worker_threads.Worker')
      super(...args)
    }
  }

  wrap(net.Socket.prototype, 'connect', 'network', 'net.Socket.connect')
  wrap(net.Server.prototype, 'listen', 'network', 'net.Server.listen')
  wrap(dgram, 'createSocket', 'network', 'dgram.createSocket')

  for (const name of FS_WRITE_CALLS) {
    wrap(fs, name, 'fs-write', `fs.${name}`)
    wrap(fs, `${name}Sync`, 'fs-write', `fs.${name}Sync`)
  }
  for (const name of PROMISE_WRITE_CALLS) {
    wrap(fs.promises, name, 'fs-write', `fs.promises.${name}`)
  }
  const openFlags = (args) => opensForWrite(args[1])
  wrap(fs, 'open', 'fs-write', 'fs.open', openFlags)
  wrap(fs, 'openSync', 'fs-write', 'fs.openSync', openFlags)
  wrap(fs.promises, 'open', 'fs-write', 'fs.promises.open', openFlags)

  syncBuiltinESMExports()
}

/**
 * Turns the guard on for one test file. Idempotent; a later call switches to the new file and
 * clears the previous file's violations.
 */
export function activate(file) {
  const state = guardState()
  if (!state.installed) {
    installPatches()
    state.installed = true
  }
  const source = state.originalReadFileSync.call(fs, file, 'utf8')
  state.file = path.relative(process.cwd(), file) || file
  state.allowed = allowedCapabilities(source)
  state.violations = []
  state.fileViolations = []
  state.active = true
}

/** Stops guarding, for runner work that follows a file. */
export function deactivate() {
  guardState().active = false
}

/** Every violation the current file has recorded; `takeViolations` does not clear these. */
export function fileViolations() {
  return [...guardState().fileViolations]
}

/** Returns the violations recorded since the last call and forgets them. */
export function takeViolations() {
  const state = guardState()
  const violations = state.violations
  state.violations = []
  return violations
}

function reportAtExit() {
  const violations = fileViolations()
  if (violations.length === 0) {
    return
  }
  for (const violation of violations) {
    process.stderr.write(`${violation}\n`)
  }
  process.exitCode = 1
}

// node:test runs each file in its own process with the file as argv[1].
const runningFile = process.argv[1] ? path.resolve(process.argv[1]) : null
if (runningFile && !process.env.VITEST && isGuardedNodeTestFile(runningFile)) {
  activate(runningFile)
  process.on('exit', reportAtExit)
}
