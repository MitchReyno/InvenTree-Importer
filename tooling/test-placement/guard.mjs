// Node and Vitest preload this guard before test modules capture built-in functions.
// Directory-based unit and policy tests deny effects by default. Intake's named tests
// delegate decisions to intake-guard.mjs. Caught violations still fail the file.
import childProcess from 'node:child_process'
import cluster from 'node:cluster'
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import workerThreads from 'node:worker_threads'

import { intakePolicy, isIntakeTestFile } from './intake-guard.mjs'
import allow from './allow.cjs'
import coverage from './coverage.cjs'
import kinds from './test-kind.cjs'

export const CAPABILITIES = allow.CAPABILITIES

const GUARD_STATE = Symbol.for('invimport.testPlacementGuard')

// Outside the intake server, the kinds that stay in process.
const NODE_TEST_GUARDED_KINDS = new Set(['unit', 'policy'])
const VITEST_GUARDED = /\.(?:dom\.|policy\.)?test\.ts$/

// What the guard does with each export of the modules it watches: see `coverage.cjs`.
export const COVERAGE = coverage.COVERAGE

const MODULES = {
  'node:child_process': childProcess,
  'node:cluster': cluster,
  'node:dgram': dgram,
  'node:dns': dns,
  'node:dns/promises': dns.promises,
  'node:fs': fs,
  'node:fs/promises': fs.promises,
  'node:net': net,
  // Load through require first so named ESM imports see the patched constructor.
  'node:sqlite': createRequire(import.meta.url)('node:sqlite'),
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
  return file.endsWith('.test.ts') && NODE_TEST_GUARDED_KINDS.has(kinds.suffixKind(file))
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
    sharpPatched: false,
    originalReadFileSync: fs.readFileSync,
  }
}

function guardState() {
  globalThis[GUARD_STATE] ??= createState()
  return globalThis[GUARD_STATE]
}

// The runners transform files with workers and write caches. A call is theirs when the nearest
// caller outside Node's internals and this file is a runner, or a tool (esbuild, Vite) that a
// runner called. A test's own call to esbuild or Vite is the test's.
const RUNNER_FRAME = /[\\/]node_modules[\\/](?:tsx|vitest|@vitest[\\/][^\\/]+|tinypool)[\\/]/
const TOOL_FRAME = /[\\/]node_modules[\\/](?:esbuild|get-tsconfig|vite)[\\/]/
const GUARD_FILE = new URL(import.meta.url).pathname

function callerFrames() {
  const limit = Error.stackTraceLimit
  const prepare = Error.prepareStackTrace
  let stack
  try {
    Error.stackTraceLimit = 100
    // A test's own formatter (structured frames) would hide the callers; read Node's text.
    Error.prepareStackTrace = undefined
    stack = new Error().stack
  } finally {
    Error.stackTraceLimit = limit
    Error.prepareStackTrace = prepare
  }
  return String(stack)
    .split('\n')
    .slice(1)
    .filter((frame) => {
      // A frame with no file (`at <anonymous>`) is internal; a named one such as
      // `process.<anonymous> (file:…)`, an event listener's, is the test's own code.
      const internal =
        frame.includes('(node:') ||
        frame.includes('at node:') ||
        /(?:\(<anonymous>\)|at <anonymous>)$/.test(frame.trim())
      return !internal && !frame.includes(GUARD_FILE)
    })
}

// Vitest's matchers are bundled with its runner, so `expect(fn).toThrow()` calls `fn` from a
// Vitest frame. A Vitest call is the runner's only when no project file is on the stack.
const VITEST_FRAME = /[\\/]node_modules[\\/](?:vitest|@vitest[\\/][^\\/]+)[\\/]/
const DEPENDENCY_FRAME = /[\\/]node_modules[\\/]/

function fromToolchain() {
  const frames = callerFrames()
  for (const frame of frames) {
    if (RUNNER_FRAME.test(frame)) {
      return !VITEST_FRAME.test(frame) || frames.every((other) => DEPENDENCY_FRAME.test(other))
    }
    if (!TOOL_FRAME.test(frame)) {
      return false
    }
  }
  return false
}

function block(state, capability, call, args, receiver) {
  if (!state.active || state.allowed.has(capability)) {
    return
  }
  if (fromToolchain()) {
    return
  }
  if (state.policy?.permits(capability, call, args, receiver)) {
    return state.policy
  }
  const message = `test_placement_guard: ${capability} in ${state.file} (${call})`
  state.violations.push(message)
  state.fileViolations.push(message)
  // An exit listener that runs after the verdict cannot leave the file passing.
  const error = new Error(message)
  error.code = 'TEST_PLACEMENT_GUARD'
  if (state.verdictGiven) {
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
    if (process.env.VITEST) {
      process.emit('uncaughtException', error)
    }
  }
  throw error
}

function wrap(target, name, capability, label, shouldBlock = () => true) {
  const original = target[name]
  if (typeof original !== 'function') {
    return
  }
  const state = guardState()
  const guarded = function (...args) {
    const policy = shouldBlock(args) && block(state, capability, label, args, this)
    if (policy && capability === 'process') {
      return policy.launch(label, this, () => Reflect.apply(original, this, args))
    }
    if (state.policy && label === 'fs.open' && typeof args.at(-1) === 'function') {
      const callback = args.at(-1)
      args[args.length - 1] = (error, fd) => {
        if (!error) {
          state.policy.opened(fd, args[0])
        }
        callback(error, fd)
      }
    }
    const result = Reflect.apply(original, this, args)
    if (label === 'fs.openSync') {
      state.policy?.opened(result, args[0])
    }
    return result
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
          block(state, capability, `${label} (promisified)`, args, this)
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
  const check = (args) => shouldBlock(args) && block(state, capability, label, args, this)
  // A proxy keeps everything else about the original: calls without `new` (`fs.ReadStream(path)`),
  // subclassing, statics, `instanceof` and its name.
  const Guarded = new Proxy(Original, {
    apply(original, thisArg, args) {
      check(args)
      return Reflect.apply(original, thisArg, args)
    },
    construct(original, args, newTarget) {
      const policy = check(args)
      const construct = () =>
        Reflect.construct(original, args, newTarget === Guarded ? original : newTarget)
      if (policy && capability === 'process') {
        return policy.launch(label, null, construct)
      }
      return construct()
    },
    get(original, property, receiver) {
      return property === GUARDED ? true : Reflect.get(original, property, receiver)
    },
  })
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
  // `where` names the option: `flag` for file readers, `flags` for streams, as Node reads them.
  const options = args[1]
  if (!options || typeof options !== 'object') {
    return undefined
  }
  // A stream given a descriptor or FileHandle opens nothing, so Node ignores its `flags`.
  // `readFile` ignores `fd` instead and honours `flag`.
  const descriptor =
    typeof options.fd === 'number' || (options.fd && typeof options.fd === 'object')
  if (where === 'flags' && descriptor) {
    return undefined
  }
  return options[where]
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
    guardState().policy?.opened(handle, args[0])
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
/**
 * Installs the patches without guarding anything yet. Code that saves a reference to a watched
 * export when it loads, as jsdom does with `Worker`, then saves the guarded one.
 */
export function install() {
  const state = guardState()
  if (!state.installed) {
    installPatches()
    state.installed = true
  }
}

// TODO(#633): other native writers (`@napi-rs/canvas`, Vite and esbuild output, SQLite `VACUUM INTO`) pass.
// Sharp writes output files from native code, past the `fs` exports. It is a dependency of the
// packages under test, not of this tool, so it is found from the guarded file when present.
function patchSharp(file) {
  const state = guardState()
  if (state.sharpPatched) {
    return
  }
  let sharp
  try {
    sharp = createRequire(file)('sharp')
  } catch {
    return
  }
  state.sharpPatched = true
  wrap(sharp.prototype, 'toFile', 'fs-write', 'sharp.toFile')
}

export function activate(file) {
  const state = guardState()
  install()
  patchSharp(file)
  const source = state.originalReadFileSync.call(fs, file, 'utf8')
  state.file = path.relative(process.cwd(), file) || file
  state.allowed = file.includes('/intake-server/') ? new Map() : allowedCapabilities(source)
  state.policy = intakePolicy(file)
  if (state.policy && !process.execve?.[GUARDED]) {
    wrap(process, 'execve', 'process', 'process.execve')
    // So `import { execve } from 'node:process'` gets the wrapper too.
    syncBuiltinESMExports()
  }
  state.violations = []
  state.fileViolations = []
  state.active = true
}

/** Stops guarding and forgets the file, for runner work that follows it. */
export function deactivate() {
  const state = guardState()
  state.active = false
  state.policy = null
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

/**
 * Everything that fails the current file: its violations and its policy's own verdict. `ran` is
 * the number of its cases that ran and did not skip, from a runner that counts them itself.
 */
export function fileVerdict(ran) {
  const violations = fileViolations()
  const failure = guardState().policy?.finish(ran)
  if (failure) {
    violations.push(failure)
  }
  return violations
}

/**
 * Keeps guarding after the file's verdict, where the process runs no other file. A call blocked
 * from here on, such as one from an exit listener, fails the process.
 */
export function seal() {
  guardState().verdictGiven = true
}

function reportAtExit() {
  seal()
  const violations = fileVerdict()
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
const guardedHere =
  runningFile && (isIntakeTestFile(runningFile) || isGuardedNodeTestFile(runningFile))
if (guardedHere && !process.env.VITEST) {
  activate(runningFile)
  process.on('exit', reportAtExit)
}
