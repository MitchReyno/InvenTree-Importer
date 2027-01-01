import fs from 'node:fs'
import { isIPv4 } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import kinds from './intake-kind.cjs'

// A file's name is bytes, not always text. Paths are followed as strings with one character a byte.
const asBytes = (file) => Buffer.from(file, 'latin1')
const realPath = (file) => fs.realpathSync.native(file, { encoding: 'buffer' }).toString('latin1')

/** Where an entry of a resolved folder leads, or null when that cannot be told. */
function followed(entry) {
  try {
    return realPath(asBytes(entry))
  } catch (error) {
    if (error.code !== 'ENOENT') {
      return null
    }
    // A link to nothing. Any other entry was created since the line above, and adds only its name.
    const made = fs.lstatSync(asBytes(entry), { throwIfNoEntry: false })
    return made?.isSymbolicLink() ? null : entry
  }
}

/** A path's parts from the root, `..` included, or null for what is not a path. */
function partsOf(value) {
  if (value instanceof URL) {
    value = fileURLToPath(value)
  }
  if (!value || (typeof value !== 'string' && !Buffer.isBuffer(value))) {
    return null
  }
  const file = Buffer.from(value).toString('latin1')
  const from = Buffer.from(process.cwd() + path.sep).toString('latin1')
  return (path.isAbsolute(file) ? file : from + file).split(path.sep)
}

/**
 * Where a path's parts lead, missing ones included. Each is followed in turn, as the system does,
 * because `..` after a link is the folder above the link's target. `path` and the plain
 * `realpathSync` drop the two together.
 */
function follow(parts) {
  let current = path.sep
  for (const part of parts) {
    if (part !== '..') {
      current = followed(path.join(current, part))
    } else if (fs.existsSync(asBytes(current)) || inScratch(current)) {
      current = path.dirname(current)
    } else {
      // A recursive `mkdir` makes each missing folder it passes, so this one would be made outside.
      return null
    }
    if (current === null) {
      return null
    }
  }
  return current
}

function canonical(value) {
  const parts = partsOf(value)
  return parts && follow(parts)
}

/**
 * The entry a path names in its folder, which may itself be a link. A path ending in `/`, `.` or
 * `..` names the folder a link leads to instead.
 */
function entryOf(value) {
  const parts = partsOf(value)
  const folder = parts && follow(parts.slice(0, -1))
  return folder && path.join(folder, parts.at(-1))
}

function inScratch(file) {
  return file !== null && file.startsWith(realPath(tmpdir()) + path.sep)
}

function temporary(value) {
  return inScratch(canonical(value))
}

/** What a call changes as an entry of its folder, even a link to nothing, or null for other calls. */
function entryTargets(call, args) {
  if (/\.rename(Sync)?$/.test(call)) {
    return args.slice(0, 2)
  }
  if (/\.symlink(Sync)?$/.test(call)) {
    return [args[1]]
  }
  return /\.(unlink|rm|rmdir|lchown|lchmod|lutimes)(Sync)?$/.test(call) ? [args[0]] : null
}

/**
 * Whether all that `cp` may write is in scratch. Node replaces a link at the destination or writes
 * through it, and may name the files below with `path.join`, which drops a link before `..`.
 */
function copiesIntoScratch(to) {
  const readings = typeof to === 'string' ? [to, path.resolve(to)] : [to]
  return readings.every((file) => temporary(file) && inScratch(entryOf(file)))
}

function writeTargets(call, args, receiver) {
  if (call.startsWith('FileHandle.')) {
    return [receiver]
  }
  if (/\.(?:copyFile|backup)(?:Sync)?$/.test(call)) {
    return [args[1]]
  }
  if (/\.link(?:Sync)?$/.test(call)) {
    return args.slice(0, 2)
  }
  // TODO(#1889): `mkdtemp` makes a folder beside what its prefix names.
  return [args[0]]
}

function loopback(host) {
  return host === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.'))
}

function endpoint(args, udp, bind) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args
  if (typeof first === 'string' && !/^\d+$/.test(first)) {
    return { path: first }
  }
  if (first?.path) {
    return { path: first.path }
  }
  const host = first?.host ?? first?.address ?? (typeof second === 'string' ? second : undefined)
  return {
    host: host ?? (bind ? undefined : udp ? '127.0.0.1' : 'localhost'),
    port: Number(first?.port ?? first),
  }
}

function observeNetwork() {
  const servers = new Set()
  return (call, args, socket) => {
    if (call.startsWith('dns')) {
      return call.endsWith('.lookup') && loopback(args[0])
    }
    if (call === 'dgram.createSocket') {
      return true
    }
    const udp = call.startsWith('dgram.')
    const bind = call === 'net.Server.listen' || call === 'dgram.Socket.bind'
    if (call === 'dgram.Socket.send') {
      try {
        socket.remoteAddress()
        return true
      } catch {
        const index = typeof args[2] === 'number' ? 3 : 1
        args = args.slice(index)
      }
    }
    const target = endpoint(args, udp, bind)
    if (bind) {
      const allowed = target.path ? temporary(target.path) : loopback(target.host)
      socket.prependOnceListener('listening', () => {
        const address = socket.address()
        // TODO(#1890): a relative path is read again here, maybe from another working directory.
        const entry =
          typeof address === 'string'
            ? { path: canonical(address) }
            : { host: address.address, port: address.port, udp }
        servers.add(entry)
        socket.once('close', () => servers.delete(entry))
      })
      return allowed
    }
    for (const entry of servers) {
      if (target.path) {
        if (entry.path && entry.path === canonical(target.path)) {
          return true
        }
      } else if (
        entry.udp === udp &&
        entry.port === target.port &&
        (entry.host === target.host ||
          (target.host === 'localhost' && ['::1', '127.0.0.1'].includes(entry.host)))
      ) {
        return true
      }
    }
    return false
  }
}

function countCases(record) {
  const { beforeEach } = process.getBuiltinModule('node:test')
  beforeEach((t) => {
    record.ran++
    const skip = t.skip.bind(t)
    let skipped = false
    t.skip = (...args) => {
      if (!skipped) {
        record.ran--
      }
      skipped = true
      return skip(...args)
    }
  })
}

const INTAKE_TEST_FILE = /\/intake-server\/((?:src|tests)\/.+\.test\.ts)$/

/** Whether a path is an intake-server test file, which the intake policy places. */
export function isIntakeTestFile(file) {
  return INTAKE_TEST_FILE.test(file)
}

export function intakePolicy(file) {
  const match = INTAKE_TEST_FILE.exec(file)
  if (!match) {
    return null
  }
  const relative = match[1]
  const kind = kinds.intakeKind(relative)
  const functional = kind === 'functional' || kind === 'serial'
  const record = { ran: 0, launched: false }
  // The named-file launcher sets this for a run with a name filter: one selected case may rightly
  // start nothing, so only whole-file runs get the functional verdict. Read before the file loads.
  const filtered = process.env.INTAKE_TEST_CASE_FILTER === '1'
  // Under Vitest the shared runner counts the cases and hands the count to `finish`.
  const underVitest = Boolean(process.env.VITEST)
  if (functional && !underVitest) {
    countCases(record)
  }
  const network = observeNetwork()
  const handles = new WeakSet()
  const descriptors = new Map()

  function owned(target) {
    if (typeof target !== 'number') {
      return handles.has(target) || temporary(target)
    }
    const previous = descriptors.get(target)
    if (!previous) {
      return false
    }
    const current = fs.fstatSync(target)
    return current.dev === previous.dev && current.ino === previous.ino
  }

  return {
    opened(handle, file) {
      if (!temporary(file)) {
        return
      }
      if (typeof handle === 'number') {
        descriptors.set(handle, fs.fstatSync(handle))
      } else {
        handles.add(handle)
        descriptors.set(handle.fd, fs.fstatSync(handle.fd))
      }
    },
    launch(call, receiver, invoke) {
      // All asynchronous child APIs reach ChildProcess.spawn, including promisified exec.
      // Count there once. A missing executable has no PID. A nonzero exit still had one.
      const execSync = call === 'child_process.execSync' || call === 'child_process.execFileSync'
      let result
      try {
        result = invoke()
      } catch (error) {
        if (execSync && error?.pid > 0) {
          record.launched = true
        }
        throw error
      }
      if (
        execSync ||
        (call === 'child_process.spawnSync' && result.pid > 0) ||
        (call === 'ChildProcess.spawn' && receiver.pid > 0) ||
        (call === 'worker_threads.Worker' && result.threadId > 0)
      ) {
        record.launched = true
      }
      return result
    },
    permits(capability, call, args, receiver) {
      if (capability === 'process') {
        return functional
      }
      if (functional || kind === 'integration') {
        return true
      }
      if (capability === 'network') {
        return network(call, args, receiver)
      }
      if (/\.cp(Sync)?$/.test(call)) {
        return copiesIntoScratch(args[1])
      }
      const entries = entryTargets(call, args)
      if (entries) {
        return entries.every((entry) => inScratch(entryOf(entry)))
      }
      return writeTargets(call, args, receiver).every(owned)
    },
    /** `ran` is the file's cases that ran and did not skip, where the runner counts them. */
    finish(ran) {
      // A verdict asked for with no count would pass the file unchecked.
      if (functional && underVitest && ran === undefined) {
        return 'test_placement_guard: functional file was not counted under Vitest: ' + relative
      }
      if (filtered) {
        return
      }
      if (functional && (ran ?? record.ran) > 0 && !record.launched) {
        return 'test_placement_guard: functional file started no process in ' + relative
      }
    },
  }
}
