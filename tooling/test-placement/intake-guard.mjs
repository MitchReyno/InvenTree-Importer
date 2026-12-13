import { tracingChannel } from 'node:diagnostics_channel'
import fs from 'node:fs'
import { isIPv4 } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import kinds from './intake-kind.cjs'

const writeRecord = fs.writeFileSync

// Walk missing components too. A symlink in a parent can lead outside the scratch tree.
function canonical(value) {
  if (value instanceof URL) {
    value = fileURLToPath(value)
  }
  if (Buffer.isBuffer(value)) {
    value = value.toString()
  }
  if (typeof value !== 'string' || !value) {
    return null
  }
  let current = path.resolve(value)
  const tail = []
  while (true) {
    try {
      return path.join(fs.realpathSync(current), ...tail)
    } catch (error) {
      if (error.code !== 'ENOENT' || fs.lstatSync(current, { throwIfNoEntry: false })) {
        return null
      }
      tail.unshift(path.basename(current))
      const parent = path.dirname(current)
      if (parent === current) {
        return null
      }
      current = parent
    }
  }
}

function temporary(value) {
  const file = canonical(value)
  return file !== null && file.startsWith(fs.realpathSync(tmpdir()) + path.sep)
}

function writeTargets(call, args, receiver) {
  // These operations affect the directory entry, even for a dangling link.
  if (/\.(unlink|rm|rmdir|lchown|lchmod|lutimes|symlink)(Sync)?$/.test(call)) {
    const target = call.includes('symlink') ? args[1] : args[0]
    if (typeof target === 'string' || Buffer.isBuffer(target)) {
      const file = path.resolve(String(target))
      return [path.join(path.dirname(file), '.entry')]
    }
    return [target]
  }
  if (call.startsWith('FileHandle.')) {
    return [receiver]
  }
  if (/\.(?:copyFile|cp|symlink|backup)(?:Sync)?$/.test(call)) {
    return [args[1]]
  }
  if (/\.(?:rename|link)(?:Sync)?$/.test(call)) {
    return args.slice(0, 2)
  }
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

function observeNetwork(record) {
  const servers = new Set()
  return (call, args, socket) => {
    if (call.startsWith('dns')) {
      record.dns.push(String(args[0]))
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
        const entry =
          typeof address === 'string'
            ? { path: canonical(address) }
            : { host: address.address, port: address.port, udp }
        record.bindings.push(entry)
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
    record.connections.push(target)
    return false
  }
}

function countCases(record) {
  // Node traces declaratively skipped cases but omits their beforeEach hooks.
  tracingChannel('node.test').start.subscribe(({ type, name }) => {
    if (type === 'test' && name !== '<root>') {
      record.total++
    }
  })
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

export function intakePolicy(file) {
  const match = /\/intake-server\/((?:src|tests)\/.+\.test\.ts)$/.exec(file)
  if (!match) {
    return null
  }
  const relative = match[1]
  const log = process.env.INTAKE_TEST_CAPABILITY_LOG
  const table = process.env.INTAKE_TEST_KIND_TABLE
  if (!log && !table && kinds.directoryLayout(relative)) {
    return null
  }
  let kind = kinds.intakeKind(relative)
  if (table) {
    const rows = JSON.parse(fs.readFileSync(table, 'utf8')).filter((row) => row.from === relative)
    if (
      rows.length !== 1 ||
      !['serial', 'functional', 'integration', 'unit', 'policy'].includes(rows[0].kind)
    ) {
      throw new Error('Missing or invalid intake kind for ' + relative)
    }
    kind = rows[0].kind
  }
  const functional = kind === 'functional' || kind === 'serial'
  const record = {
    file: relative,
    processes: [],
    bindings: [],
    connections: [],
    dns: [],
    writes: [],
    ran: 0,
    total: 0,
  }
  if (log || functional) {
    countCases(record)
  }
  const network = observeNetwork(record)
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
          record.processes.push(call)
        }
        throw error
      }
      if (
        execSync ||
        (call === 'child_process.spawnSync' && result.pid > 0) ||
        (call === 'ChildProcess.spawn' && receiver.pid > 0) ||
        (call === 'worker_threads.Worker' && result.threadId > 0)
      ) {
        record.processes.push(call)
      }
      return result
    },
    permits(capability, call, args, receiver) {
      if (capability === 'process') {
        return Boolean(log) || functional
      }
      if (!log && (functional || kind === 'integration')) {
        return true
      }
      if (capability === 'network') {
        return network(call, args, receiver) || Boolean(log)
      }
      const targets = writeTargets(call, args, receiver)
      const outside = targets.filter((target) => !owned(target))
      if (outside.length === 0) {
        return true
      }
      record.writes.push(...outside.map(String))
      return Boolean(log)
    },
    finish() {
      if (log) {
        const name = Buffer.from(relative).toString('base64url') + '.json'
        writeRecord(
          path.join(log, name),
          JSON.stringify({ ...record, skipped: record.total - record.ran }),
          { flag: 'wx' },
        )
      } else if (functional && record.ran > 0 && !record.processes.length) {
        return 'test_placement_guard: functional file started no process in ' + relative
      }
    },
  }
}
