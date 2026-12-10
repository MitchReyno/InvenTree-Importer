// Runtime placement guard for unit and policy tests. See TESTING.md, "Placement".
//
// Loaded with `--import` by node:test package scripts, and in Vitest as a setup file with the
// runner in vitest-runner.mjs. In a guarded
// file it blocks every call that starts a process, a worker, a socket or a filesystem write,
// whatever path the call takes. A blocked call is recorded before it throws, so the file still
// fails when the code under test catches the error.
import childProcess from 'node:child_process'
import cluster from 'node:cluster'
import dgram from 'node:dgram'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import sqlite from 'node:sqlite'
import { promisify } from 'node:util'
import workerThreads from 'node:worker_threads'

import allow from './allow.cjs'

export const CAPABILITIES = allow.CAPABILITIES

const GUARD_STATE = Symbol.for('invimport.testPlacementGuard')

const NODE_TEST_GUARDED = /[\\/]tests[\\/](?:unit|policy)[\\/]/
const VITEST_GUARDED = /\.(?:dom\.|policy\.)?test\.ts$/

// Every function export of the modules the guard watches, sorted into what the guard does with
// it. `tooling/tests/test-placement-coverage.test.mjs` checks that each export on the running Node is listed
// exactly once, so an API added by a Node upgrade, or one missed here, fails that test.
//
// - blocked: always blocked.
// - openFlags: blocked when its open flags would write (`flags` gives where they are).
// - descriptorWrite: blocked unless it writes to standard output or standard error.
// - fileDatabase: blocked unless it opens an in-memory or read-only database.
// - viaPrototype: reaches its effect only through a guarded prototype method, named here.
// - readOnly: reviewed as unable to start a process, open a socket or change a file.
// - platformOnly: listed above but exported only on some platforms (`lchmod` needs O_SYMLINK,
//   which Linux lacks); when absent there is nothing to guard.
//
// Node's internal bindings (`process.binding`) and code that captured a function before the guard
// loaded are out of reach: the guard places ordinary tests; it is not a sandbox.
export const COVERAGE = {
  'node:child_process': {
    capability: 'process',
    blocked: [
      '_forkChild',
      'exec',
      'execFile',
      'execFileSync',
      'execSync',
      'fork',
      'spawn',
      'spawnSync',
    ],
    viaPrototype: { ChildProcess: 'ChildProcess.prototype.spawn' },
  },
  'node:cluster': {
    capability: 'process',
    blocked: ['fork'],
    readOnly: ['Worker', 'disconnect', 'setupMaster', 'setupPrimary'],
  },
  'node:worker_threads': {
    capability: 'process',
    blockedClasses: ['Worker'],
    readOnly: [
      'BroadcastChannel',
      'MessageChannel',
      'MessagePort',
      'getEnvironmentData',
      'isMarkedAsUntransferable',
      'markAsUncloneable',
      'markAsUntransferable',
      'moveMessagePortToContext',
      'postMessageToThread',
      'receiveMessageOnPort',
      'setEnvironmentData',
    ],
  },
  'node:net': {
    capability: 'network',
    blocked: ['_createServerHandle'],
    blockedClasses: ['BoundSocket', '_TransferredBoundSocket'],
    viaPrototype: {
      Server: 'Server.prototype.listen',
      Socket: 'Socket.prototype.connect',
      Stream: 'Socket.prototype.connect',
      connect: 'Socket.prototype.connect',
      createConnection: 'Socket.prototype.connect',
      createServer: 'Server.prototype.listen',
    },
    readOnly: [
      'BlockList',
      'SocketAddress',
      '_normalizeArgs',
      'getDefaultAutoSelectFamily',
      'getDefaultAutoSelectFamilyAttemptTimeout',
      'isIP',
      'isIPv4',
      'isIPv6',
      'setDefaultAutoSelectFamily',
      'setDefaultAutoSelectFamilyAttemptTimeout',
    ],
  },
  'node:dgram': {
    capability: 'network',
    blocked: ['_createSocketHandle', 'createSocket'],
    viaPrototype: { Socket: 'Socket.prototype.bind, connect and send' },
  },
  'node:fs': {
    capability: 'fs-write',
    platformOnly: ['lchmod', 'lchmodSync'],
    blocked: [
      'appendFile',
      'appendFileSync',
      'chmod',
      'chmodSync',
      'chown',
      'chownSync',
      'copyFile',
      'copyFileSync',
      'cp',
      'cpSync',
      'createWriteStream',
      'fchmod',
      'fchmodSync',
      'fchown',
      'fchownSync',
      'ftruncate',
      'ftruncateSync',
      'futimes',
      'futimesSync',
      'lchmod',
      'lchmodSync',
      'lchown',
      'lchownSync',
      'link',
      'linkSync',
      'lutimes',
      'lutimesSync',
      'mkdir',
      'mkdirSync',
      'mkdtemp',
      'mkdtempDisposableSync',
      'mkdtempSync',
      'rename',
      'renameSync',
      'rm',
      'rmSync',
      'rmdir',
      'rmdirSync',
      'symlink',
      'symlinkSync',
      'truncate',
      'truncateSync',
      'unlink',
      'unlinkSync',
      'utimes',
      'utimesSync',
      'writeFile',
      'writeFileSync',
    ],
    blockedClasses: ['FileWriteStream', 'Utf8Stream', 'WriteStream'],
    openFlags: {
      FileReadStream: 'options',
      ReadStream: 'options',
      createReadStream: 'options',
      open: 'argument',
      openSync: 'argument',
      readFile: 'options',
      readFileSync: 'options',
    },
    descriptorWrite: ['write', 'writeSync', 'writev', 'writevSync'],
    readOnly: [
      'Dir',
      'Dirent',
      'Stats',
      '_toUnixTimestamp',
      'access',
      'accessSync',
      'close',
      'closeSync',
      'exists',
      'existsSync',
      'fdatasync',
      'fdatasyncSync',
      'fstat',
      'fstatSync',
      'fsync',
      'fsyncSync',
      'glob',
      'globSync',
      'lstat',
      'lstatSync',
      'openAsBlob',
      'opendir',
      'opendirSync',
      'read',
      'readSync',
      'readdir',
      'readdirSync',
      'readlink',
      'readlinkSync',
      'readv',
      'readvSync',
      'realpath',
      'realpathSync',
      'stat',
      'statSync',
      'statfs',
      'statfsSync',
      'unwatchFile',
      'watch',
      'watchFile',
    ],
  },
  'node:fs/promises': {
    capability: 'fs-write',
    platformOnly: ['lchmod'],
    blocked: [
      'appendFile',
      'chmod',
      'chown',
      'copyFile',
      'cp',
      'lchmod',
      'lchown',
      'link',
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
    ],
    // A FileHandle can change a file only when `open` gave it write flags, which is blocked.
    openFlags: { open: 'argument', readFile: 'options' },
    readOnly: [
      'access',
      'glob',
      'lstat',
      'opendir',
      'readdir',
      'readlink',
      'realpath',
      'stat',
      'statfs',
      'watch',
    ],
  },
  'node:sqlite': {
    capability: 'fs-write',
    blocked: ['backup'],
    fileDatabase: ['DatabaseSync'],
    // Built only through a database, which the guard has already checked.
    readOnly: ['Session', 'StatementSync'],
  },
  // The prototype of the handles `fs/promises.open` returns; patched on the first open.
  FileHandle: {
    capability: 'fs-write',
    blocked: [
      'appendFile',
      'chmod',
      'chown',
      'createWriteStream',
      'truncate',
      'utimes',
      'write',
      'writeFile',
      'writev',
    ],
    readOnly: [
      'createReadStream',
      'datasync',
      'getAsyncId',
      'read',
      'readFile',
      'readLines',
      'readableWebStream',
      'readv',
      'stat',
      'sync',
    ],
  },
}

const MODULES = {
  'node:child_process': childProcess,
  'node:cluster': cluster,
  'node:dgram': dgram,
  'node:fs': fs,
  'node:fs/promises': fs.promises,
  'node:net': net,
  'node:sqlite': sqlite,
  'node:worker_threads': workerThreads,
}

const GUARDED = Symbol.for('invimport.testPlacementGuard.guarded')

const READ_ONLY_FLAGS = new Set(['r', 'rs', 'sr'])
const STANDARD_STREAMS = new Set([1, 2])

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
    const writes = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT
    return (flags & (writes | fs.constants.O_TRUNC)) !== 0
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
    fileHandlePrototype: null,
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
  guarded[GUARDED] = true
  replace(target, name, guarded)
}

function wrapClass(target, name, capability, label, shouldBlock = () => true) {
  const Original = target[name]
  if (typeof Original !== 'function') {
    return
  }
  const state = guardState()
  const Guarded = class extends Original {
    constructor(...args) {
      if (shouldBlock(args)) {
        block(state, capability, label)
      }
      super(...args)
    }

    // Objects Node builds with the original class must still pass `instanceof`.
    static [Symbol.hasInstance](value) {
      return value instanceof Original
    }
  }
  Object.defineProperty(Guarded, 'name', { value: Original.name })
  Guarded[GUARDED] = true
  replace(target, name, Guarded)
}

// Some exports are lazy getters (`fs.Utf8Stream`), so they are redefined rather than assigned.
function replace(target, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(target, name)
  Object.defineProperty(target, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: descriptor?.enumerable ?? true,
  })
}

/** The open flags a call passes, from its options object or its flags argument. */
function openFlagsOf(where, args) {
  if (typeof args[0] === 'number' || (args[0] && typeof args[0].fd === 'number')) {
    return undefined
  }
  if (where === 'argument') {
    // `open(path, callback)` takes the default read flag.
    return typeof args[1] === 'function' ? undefined : args[1]
  }
  const options = args[1]
  return options && typeof options === 'object' ? (options.flag ?? options.flags) : undefined
}

function installPatches() {
  for (const [specifier, coverage] of Object.entries(COVERAGE)) {
    const target = MODULES[specifier]
    if (!target) {
      continue
    }
    const capability = coverage.capability
    const label = (name) => `${specifier.slice(5)}.${name}`
    for (const name of coverage.blocked ?? []) {
      wrap(target, name, capability, label(name))
    }
    for (const name of coverage.blockedClasses ?? []) {
      wrapClass(target, name, capability, label(name))
    }
    for (const [name, where] of Object.entries(coverage.openFlags ?? {})) {
      const writes = (args) => opensForWrite(openFlagsOf(where, args))
      const isClass = /^[A-Z]/.test(name)
      ;(isClass ? wrapClass : wrap)(target, name, capability, label(name), writes)
    }
    for (const name of coverage.descriptorWrite ?? []) {
      wrap(target, name, capability, label(name), (args) => !STANDARD_STREAMS.has(args[0]))
    }
    for (const name of coverage.fileDatabase ?? []) {
      // Checked at construction, so a database built with `open: false` and opened later is too.
      wrapClass(target, name, capability, label(name), ([location, options]) => {
        const inMemory = location === ':memory:'
        return !inMemory && options?.readOnly !== true
      })
    }
  }

  // FileHandle is not exported; its prototype is reached through the first handle opened.
  const guardedOpen = fs.promises.open
  const openPatchingHandles = async function (...args) {
    const handle = await Reflect.apply(guardedOpen, this, args)
    patchFileHandle(Object.getPrototypeOf(handle))
    return handle
  }
  openPatchingHandles[GUARDED] = true
  replace(fs.promises, 'open', openPatchingHandles)

  wrap(childProcess.ChildProcess.prototype, 'spawn', 'process', 'ChildProcess.spawn')
  wrap(net.Socket.prototype, 'connect', 'network', 'net.Socket.connect')
  wrap(net.Server.prototype, 'listen', 'network', 'net.Server.listen')
  for (const method of ['bind', 'connect', 'send']) {
    wrap(dgram.Socket.prototype, method, 'network', `dgram.Socket.${method}`)
  }

  syncBuiltinESMExports()
}

function patchFileHandle(prototype) {
  const state = guardState()
  if (state.fileHandlePrototype) {
    return
  }
  state.fileHandlePrototype = prototype
  for (const name of COVERAGE.FileHandle.blocked) {
    wrap(prototype, name, 'fs-write', `FileHandle.${name}`)
  }
}

/** A watched module, or the FileHandle prototype once a handle has been opened; for the coverage test. */
export function watchedModule(specifier) {
  return specifier === 'FileHandle' ? guardState().fileHandlePrototype : MODULES[specifier]
}

/** Whether a watched export is wrapped; for the coverage test. */
export function isGuardedExport(specifier, name) {
  return watchedModule(specifier)?.[name]?.[GUARDED] === true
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

/** Stops guarding and forgets the file, for runner work that follows it. */
export function deactivate() {
  const state = guardState()
  state.active = false
  state.violations = []
  state.fileViolations = []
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
