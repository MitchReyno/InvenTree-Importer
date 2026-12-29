// Byte transport only. The TLS identities and application protocol terminate at the two peers.
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { Duplex } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { connect } from 'node:net'
import { spawn } from 'node:child_process'
import { once, setMaxListeners } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { closesInTime, startFailure, stopChild, whenClosed } from './relay-child.mjs'
const key = process.env.INTAKE_VM_API_KEY_PROVIDER
const codex = process.env.INTAKE_VM_CODEX_SUBSCRIPTION === '1'
const subscription = process.env.INTAKE_VM_CLAUDE_SUBSCRIPTION === '1'
const [vm, port, directory, image, coordinator] = process.argv.slice(2)
if (key === undefined && !codex && !subscription) {
  throw new Error('expected one provider route')
}
if (
  (key !== undefined && (codex || subscription || !['claude', 'codex'].includes(key))) ||
  (codex && subscription) ||
  !/^[a-z0-9][a-z0-9-]*$/.test(vm) ||
  !isAbsolute(directory) ||
  !/^\/[a-zA-Z0-9_./-]+$/.test(directory) ||
  !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$/.test(image) ||
  !/^[0-9]+$/.test(port) ||
  Number(port) < 1 ||
  Number(port) > 65535 ||
  (coordinator && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(coordinator))
) {
  throw new Error('expected VM name, coordinator port, private guest directory and runner image')
}
// Run the other end of the byte pipe in the coordinator's network namespace. The
// coordinator only listens on loopback, even with Docker's network_mode set to none.
const pump = `
  const socket = require('node:net').connect(Number(process.argv[1]), '127.0.0.1')
  socket.once('connect', () => {
    process.stderr.write('ready\\n')
    process.stdin.pipe(socket)
    socket.pipe(process.stdout)
  })
  socket.on('error', () => process.exit(1))
  socket.on('close', () => process.exit())
`
/** How long a pump may take to report its socket open. */
const DEFAULT_PEER_START_MS = 15000
const rawPeerStart = process.env.INTAKE_TEST_RELAY_PEER_START_MS
const PEER_START_MS =
  rawPeerStart === undefined || rawPeerStart === ''
    ? DEFAULT_PEER_START_MS
    : (() => {
        const parsed = Number(rawPeerStart)
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new Error(`invalid_relay_peer_start_ms: ${rawPeerStart}`)
        }
        return parsed
      })()
/** What each peer's last failed start was reported as, so a retry loop reports it once. */
const reportedFailures = new Map()

/** Logs why `peer` failed to start unless its last start failed alike; a start that works clears it. */
function reportStart(peer, socketPath, failure) {
  const name = `${peer} ${socketPath ?? ''}`
  if (!failure) {
    reportedFailures.delete(name)
    return
  }
  // Numbers, such as the time in Lima's messages, change on every attempt.
  const report = `${failure.reason} ${failure.detail.replace(/\d+/g, '')}`
  if (failure.reason === 'stopped' || reportedFailures.get(name) === report) {
    return
  }
  reportedFailures.set(name, report)
  const record = { event: 'relay_peer_start_failed', peer, socket: socketPath, ...failure }
  process.stderr.write(JSON.stringify(record) + '\n')
}

/** Ends the pump's input and leaves it to pass on what it holds, then stops it if it stays. */
async function finishPump(peer, closed) {
  peer.stdin.end()
  if (!(await closesInTime(closed))) {
    await stopChild(peer, closed)
  }
}

// `signal` abandons the attempt and stops its pump.
async function connectCoordinator(signal) {
  if (!coordinator) {
    const socket = connect(Number(port), '127.0.0.1')
    const abandon = () => socket.destroy()
    signal?.addEventListener('abort', abandon, { once: true })
    try {
      await once(socket, 'connect', { signal })
    } catch (error) {
      socket.destroy()
      throw error
    } finally {
      signal?.removeEventListener('abort', abandon)
    }
    return socket
  }
  const peer = spawn('docker', ['exec', '-i', coordinator, 'node', '-e', pump, port], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const closed = whenClosed(peer)
  peer.stdin.on('error', () => {})
  const failure = await startFailure(peer, closed, { timeoutMs: PEER_START_MS, signal })
  reportStart(coordinator, undefined, failure)
  if (failure) {
    await stopChild(peer, closed)
    throw new Error('coordinator_unavailable')
  }
  const socket = Duplex.from({ readable: peer.stdout, writable: peer.stdin })
  peer.once('close', () => socket.destroy())
  socket.once('close', () => void finishPump(peer, closed))
  return socket
}
const delivery = process.env.INTAKE_VM_EVIDENCE_DELIVERY || 'file'
if (delivery !== 'inline' && delivery !== 'file') throw new Error('invalid_evidence_delivery')
/** The most slots a session limit can set (MAX_SESSION_SLOTS in agents/session/slots.service.ts). */
const DEFAULT_RELAY_TURNS = 8
const relayTurnsSetting = process.env.INTAKE_VM_RELAY_TURNS ?? String(DEFAULT_RELAY_TURNS)
if (!/^[1-8]$/.test(relayTurnsSetting)) throw new Error('invalid_relay_turns')
const relayTurns = Number(relayTurnsSetting)

// A subscription relay also carries its provider's status connection, its credential command
// connection and its model catalogue connections. The credential service is the TLS client on
// each (see intake-server/src/agents/shared-vm/provider-status.ts, credentials/credential-command.ts and
// model-catalog.ts, which also name the sockets); this end only moves bytes.
// `INTAKE_VM_STATUS_FORWARDING=0` carries turns only, and starts nothing in the credential and
// catalogue services.
const forwardingSetting = process.env.INTAKE_VM_STATUS_FORWARDING ?? '1'
if (forwardingSetting !== '0' && forwardingSetting !== '1') {
  throw new Error('invalid_status_forwarding')
}
const forwarding = forwardingSetting === '1'
const statusContainer = !forwarding
  ? undefined
  : codex
    ? 'bench-codex-management'
    : subscription
      ? 'bench-claude-management'
      : undefined
const statusSocket = '/tmp/bench-status/status.sock'
const commandSocket = '/tmp/bench-status/command.sock'
const catalogSocket = '/tmp/bench-status/catalog.sock'
// Claude's catalogue runs in a container with no network of its own; Codex's in its management one.
const catalogContainer = codex ? statusContainer : subscription ? 'bench-claude-catalog' : undefined
const statusPump = `
  // Before the socket opens, it ends by itself when the relay closes its input or in 10 s.
  const starting = setTimeout(() => process.exit(1), 10000)
  const abandoned = () => process.exit()
  process.stdin.once('end', abandoned)
  const socket = require('node:net').connect(process.argv[1])
  socket.once('connect', () => {
    clearTimeout(starting)
    process.stdin.off('end', abandoned)
    process.stderr.write('ready\\n')
    process.stdin.pipe(socket)
    socket.pipe(process.stdout)
  })
  socket.on('error', () => process.exit(1))
  socket.on('close', () => process.exit())
`
/** A missing or older credential service is retried less and less often, up to this. */
const STATUS_RETRY_MAX_MS = 30000
const stopping = new AbortController()
// Every lane and status carrier listens for the stop.
setMaxListeners(64, stopping.signal)

/** Resolves `value` after `ms`, or as soon as `signal` aborts, leaving no timer behind. */
function waitFor(ms, value, signal) {
  return delay(ms, value, { signal }).catch(() => value)
}

/** Starts the pump in the management container; resolves once it reports its socket open. */
async function openStatusPeer(container, socketPath) {
  const peer = spawn(
    'limactl',
    [
      'shell',
      '--workdir=/',
      vm,
      'sudo',
      'docker',
      'exec',
      '-i',
      container,
      'node',
      '-e',
      statusPump,
      socketPath,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  // Registered at spawn, so an exit at any point is seen.
  const exited = whenClosed(peer)
  peer.stdin.on('error', () => {})
  const failure = await startFailure(peer, exited, {
    timeoutMs: PEER_START_MS,
    signal: stopping.signal,
  })
  reportStart(container, socketPath, failure)
  if (failure) {
    await stopChild(peer, exited)
    return undefined
  }
  return { peer, exited }
}

/** Carries one connection until either end closes; false when it couldn't be opened. */
async function carryStatusOnce(container, socketPath) {
  const opened = await openStatusPeer(container, socketPath)
  if (!opened) {
    return false
  }
  const { peer, exited } = opened
  // Giving up on the coordinator stops its pump too, so no attempt is left behind.
  const giveUp = new AbortController()
  // A containerized coordinator's pump has the same limit of its own, which logs why it failed.
  const timer = coordinator ? undefined : setTimeout(() => giveUp.abort(), PEER_START_MS)
  const abandon = () => giveUp.abort()
  stopping.signal.addEventListener('abort', abandon, { once: true })
  void exited.then(abandon)
  const socket = await connectCoordinator(giveUp.signal).catch(() => undefined)
  clearTimeout(timer)
  stopping.signal.removeEventListener('abort', abandon)
  if (!socket) {
    await stopChild(peer, exited)
    return false
  }
  try {
    socket.on('error', () => socket.destroy())
    socket.once('close', () => void stopChild(peer, exited))
    socket.pipe(peer.stdin)
    peer.stdout.pipe(socket)
    const stop = () => socket.destroy()
    stopping.signal.addEventListener('abort', stop, { once: true })
    await exited
    stopping.signal.removeEventListener('abort', stop)
  } finally {
    socket.destroy()
    await stopChild(peer, exited)
  }
  return true
}

/** Keeps one connection from the credential service's socket to the coordinator. */
async function carryStatus(container, socketPath) {
  let retryMs = 500
  while (!stopping.signal.aborted) {
    // A status or catalogue failure never ends the relay: turns keep running while it retries.
    const carried = await carryStatusOnce(container, socketPath).catch(() => false)
    if (carried) {
      retryMs = 500
    } else {
      retryMs = Math.min(retryMs * 2, STATUS_RETRY_MAX_MS)
    }
    await waitFor(retryMs, undefined, stopping.signal)
  }
}
// Each on its own connection, so a catalogue read or a credential command of many seconds never
// holds a status read.
const status = statusContainer
  ? Promise.all([
      carryStatus(statusContainer, statusSocket).catch(() => {}),
      carryStatus(statusContainer, commandSocket).catch(() => {}),
      // Two, so the worker's sign-in generation check needn't wait for a read in progress.
      carryStatus(catalogContainer, catalogSocket).catch(() => {}),
      carryStatus(catalogContainer, catalogSocket).catch(() => {}),
    ])
  : undefined
/** The guest's claim report: TURN_CLAIMED_MARKER in intake-server/src/agents/shared-vm/turns/turn-claimed.ts. */
const TURN_CLAIMED_MARKER = 'bench-turn-claimed'
/** How long a lane that ended unclaimed waits, so a refusing coordinator can't make it spin. */
const UNCLAIMED_RETRY_MS = 500

/** This relay's route, as the turn keeper names it (tooling/deployment/keeper/container-specs.mjs). */
const ROUTE = key ? key + '-key' : codex ? 'codex' : 'claude'

/**
 * The guest command for one turn connection. The turn keeper creates and removes the launch's
 * containers, mounting what `selector` asks for; its client attaches this connection to them and
 * holds the run until it ends.
 */
function guestArgs(runId, selector) {
  return [
    'shell',
    '--workdir=/',
    vm,
    'sudo',
    'bench-turn',
    'launch',
    runId,
    ROUTE,
    'tools',
    delivery,
    directory,
    image,
    selector,
  ]
}

/** Asks the turn keeper to stop a run, from a separate guest command. */
function stopRun(runId, options) {
  return spawn(
    'limactl',
    ['shell', '--workdir=/', vm, 'sudo', 'bench-turn', 'stop', runId],
    options,
  )
}

/** A longer unfinished line can't be the claim report, so it is forwarded instead of kept. */
const MAX_HELD_LINE_CHARS = 4096
// A JSON record, a guest's log record or a launch record, is held whole up to the intake log's
// record limit (`MAX_RECORD_BYTES`), so another lane's output can't land inside it.
const MAX_HELD_RECORD_CHARS = 65_536

/** Forwards the guest's standard error by line, except its claim report, which calls `onClaimed`. */
function watchGuestErrors(stream, onClaimed) {
  const decoder = new StringDecoder('utf8')
  let partial = ''
  // After an overlong fragment was forwarded, the rest of its line is never a claim report.
  let midLine = false

  const forward = (text) => {
    process.stderr.write(text)
  }

  stream.on('data', (bytes) => {
    const lines = (partial + decoder.write(bytes)).split('\n')
    partial = lines.pop()
    for (const line of lines) {
      if (line === TURN_CLAIMED_MARKER && !midLine) {
        onClaimed()
      } else {
        forward(line + '\n')
      }
      midLine = false
    }
    const limit = partial.startsWith('{') ? MAX_HELD_RECORD_CHARS : MAX_HELD_LINE_CHARS
    if (partial.length > limit) {
      // Ended as a line of its own, so no other lane's line can land inside it.
      forward(partial + '\n')
      partial = ''
      midLine = true
    }
  })
  stream.on('end', () => {
    const rest = partial + decoder.end()
    if (rest) {
      forward(rest + '\n')
    }
  })
}

/**
 * A lane's offer to the coordinator, before any guest exists: `bench-lane/2`, the provider, its
 * sign-in method and `tools`, the one kind of guest (see
 * intake-server/src/agents/shared-vm/lane-offers.ts), and nothing else until it says `go`.
 */
const LANE_OFFER =
  ['bench-lane/2', key ?? ROUTE, key ? 'api_key' : 'subscription', 'tools'].join(' ') + '\n'
/**
 * The coordinator's request to start this lane's guest for one waiter, naming what the turn keeper
 * mounts: the route's default, one credential version, or nothing for a probe.
 */
const START_LINE = /^go (default|probe|[0-9a-f]{32})$/
/** Long enough for `go` and a version ID; anything longer isn't the coordinator's. */
const MAX_START_LINE = 64

/**
 * Offers the lane and waits for the coordinator to ask for its guest, reading the start line whole
 * however it is split; resolves its selector, or false when the connection ends, says anything
 * else or the relay stops first.
 */
async function awaitStart(socket) {
  socket.write(LANE_OFFER)
  let rest = Buffer.alloc(0)
  const started = await new Promise((resolve) => {
    let received = Buffer.alloc(0)

    const finish = (value) => {
      socket.off('data', read)
      socket.off('close', closed)
      socket.off('end', closed)
      stopping.signal.removeEventListener('abort', closed)
      resolve(value)
    }

    const closed = () => finish(false)

    const read = (bytes) => {
      received = Buffer.concat([received, bytes])
      const end = received.indexOf(0x0a)
      if (end < 0) {
        if (received.length > MAX_START_LINE) {
          finish(false)
        }
        return
      }
      // Whatever follows the start line belongs to the guest's connection.
      rest = received.subarray(end + 1)
      const line = START_LINE.exec(received.subarray(0, end).toString('latin1'))
      finish(line ? line[1] : false)
    }

    socket.on('data', read)
    socket.once('close', closed)
    socket.once('end', closed)
    stopping.signal.addEventListener('abort', closed, { once: true })
  })
  socket.pause()
  if (started && rest.length) {
    socket.unshift(rest)
  }
  return started
}

/** Connects to the coordinator, retrying until it answers; undefined once the relay stops. */
async function connectLane() {
  while (!stopping.signal.aborted) {
    try {
      return await connectCoordinator(stopping.signal)
    } catch {
      await waitFor(500, undefined, stopping.signal)
    }
  }
  return undefined
}

/**
 * How long a guest launcher gets to exit once its connection has closed before it is stopped.
 * It covers the guest's own cleanup, including the paired supervisor's 12 s removal-receipt wait.
 */
const GUEST_EXIT_MS = 60_000
/** The same bound while the relay stops, inside `pnpm dev`'s 45 s stop grace. */
const GUEST_EXIT_STOPPING_MS = 20_000
/** How long the overdue stop command may take before it is killed. */
const GUEST_REMOVE_MS = 10_000

/**
 * Stops a launcher that outlived its connection: asks the turn keeper to stop the run, then stops
 * the local launcher. The keeper keeps retrying the removal after that; the coordinator's slot
 * stays held until the guest's removal receipt says the worker is gone.
 */
async function abandonGuest(child, exited, runId) {
  process.stderr.write(JSON.stringify({ event: 'guest_teardown_overdue', run_id: runId }) + '\n')
  const remove = stopRun(runId, { stdio: 'ignore' })
  const removed = whenClosed(remove)
  // The removal is bounded too, and the launcher is stopped whether or not it succeeded.
  const settled = new AbortController()
  const finished = await Promise.race([
    removed.then(() => true),
    waitFor(GUEST_REMOVE_MS, false, settled.signal),
  ])
  settled.abort()
  if (!finished) {
    await stopChild(remove, removed)
  }
  await stopChild(child, exited)
}

/**
 * Names the launch and the lane it serves (this end's coordinator port, when it has one), so an
 * operator or a smoke test can tie a guest's containers to the connection that asked for them. The
 * turn keeper creates the containers, and `bench-turn launch` records each one under this run.
 */
function launchRecord(runId, socket, selector) {
  const lane = typeof socket.localPort === 'number' ? { lane_port: socket.localPort } : {}
  return { event: 'guest_launch', run_id: runId, ...lane, role: 'dispatch', selector }
}

/** Carries one turn connection until its guest exits; resolves whether the guest was claimed. */
async function carryTurn(socket, selector, onClaimed) {
  const runId = randomUUID()
  let claimed = false
  const child = spawn('limactl', guestArgs(runId, selector), { stdio: ['pipe', 'pipe', 'pipe'] })
  process.stderr.write(JSON.stringify(launchRecord(runId, socket, selector)) + '\n')
  const exited = whenClosed(child)
  child.stdout.on('error', () => {})
  child.stderr.on('error', () => {})
  watchGuestErrors(child.stderr, () => {
    if (!claimed) {
      claimed = true
      onClaimed()
    }
  })
  child.stdin.on('error', () => socket.destroy())
  socket.on('error', () => socket.destroy())
  const stopGuest = () => {
    child.stdin.end()
    // The provider may intentionally ignore EOF, so the keeper stops the whole run.
    const stop = stopRun(runId, {
      stdio: 'ignore',
      timeout: GUEST_REMOVE_MS,
      killSignal: 'SIGKILL',
    })
    stop.on('error', () => {})
  }
  let exitTimer
  let guestExited = false
  let abandoned = false
  // A launcher that outlives its connection by this much is stopped, so the lane comes back.
  const boundExit = () => {
    if (guestExited || abandoned) {
      return
    }
    clearTimeout(exitTimer)
    const bound = stopping.signal.aborted ? GUEST_EXIT_STOPPING_MS : GUEST_EXIT_MS
    exitTimer = setTimeout(() => {
      abandoned = true
      void abandonGuest(child, exited, runId)
    }, bound)
  }
  socket.once('close', () => {
    stopGuest()
    boundExit()
  })
  socket.once('end', () => socket.destroy())
  const terminate = () => {
    socket.destroy()
    // A connection that closed before the stop left the longer bound running.
    if (exitTimer) {
      boundExit()
    }
  }
  stopping.signal.addEventListener('abort', terminate, { once: true })
  try {
    socket.pipe(child.stdin)
    child.stdout.pipe(socket)
    await exited
  } finally {
    guestExited = true
    stopping.signal.removeEventListener('abort', terminate)
    socket.destroy()
    clearTimeout(exitTimer)
  }
  return claimed
}

// Each lane carries one turn connection at a time. One lane is kept offered, with no guest, and
// the coordinator's request for its guest opens the next offer, so an idle relay starts nothing.
let lanes = 0
let readyLanes = 0
const laneRuns = new Set()

function fillLanes() {
  while (!stopping.signal.aborted && readyLanes === 0 && lanes < relayTurns) {
    startLane()
  }
}

function startLane() {
  lanes++
  readyLanes++
  let ready = true

  const leaveReady = () => {
    if (ready) {
      ready = false
      readyLanes--
    }
  }

  const run = (async () => {
    const socket = await connectLane()
    if (!socket) {
      return
    }
    socket.on('error', () => socket.destroy())
    const selector = await awaitStart(socket)
    if (!selector) {
      socket.destroy()
      // A refused or dropped offer: the replacement waits, so a refusing coordinator can't spin it.
      await waitFor(UNCLAIMED_RETRY_MS, undefined, stopping.signal)
      return
    }
    leaveReady()
    fillLanes()
    // The guest's claim report only tells whether the coordinator went on to use the connection.
    const claimed = await carryTurn(socket, selector, () => {})
    if (!claimed) {
      await waitFor(UNCLAIMED_RETRY_MS, undefined, stopping.signal)
    }
  })()
    .catch(() => {})
    .finally(() => {
      laneRuns.delete(run)
      leaveReady()
      lanes--
      fillLanes()
    })
  laneRuns.add(run)
}

process.once('SIGTERM', () => stopping.abort())
fillLanes()
await once(stopping.signal, 'abort')
while (laneRuns.size) {
  await Promise.all([...laneRuns])
}
await status
