// Each VM hop's real endpoints with the test in place of its peer: the tool worker with a
// controlled turn, the guest's turn handler on a paired TLS socket, and raw frame I/O.
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, createServer, type TLSSocket } from 'node:tls'
import type { AddressInfo } from 'node:net'
import { pairedCertificates } from './vm-pairing.ts'
import { freePort } from './free-port.ts'
import { emptyProcessingMedia, manualInputFixture } from './processing-input.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { sessionInputV6, sessionLotInputManifest } from '#/processing/session-input.ts'
import { runToolWorker } from '#/agents/shared-vm/worker-turn.ts'
import { providerProxy } from '#/agents/shared-vm/provider-proxy.ts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import type { TestScope } from './test-scope.ts'
import { scopedFiles } from './detail-clock.ts'

export type Provider = 'claude' | 'codex'

export function frameBytes(value: Record<string, unknown>) {
  const data = Buffer.from(JSON.stringify(value))
  const header = Buffer.alloc(4)
  header.writeUInt32BE(data.length)
  return Buffer.concat([header, data])
}

/** Resolves when `socket` closes, or fails the test after `ms`. */
export function closes(socket: Duplex, ms = 5000) {
  return new Promise<void>((settle, fail) => {
    if (socket.destroyed) {
      settle()
      return
    }
    const timer = setTimeout(() => fail(new Error('connection_left_open')), ms)
    timer.unref()
    socket.once('close', () => {
      clearTimeout(timer)
      settle()
    })
  })
}

/**
 * The test's side of a connection: it keeps every byte the peer sends, so a test can read the
 * frames and then check that nothing follows them before the peer ends its stream.
 */
export function wire(socket: Duplex) {
  let buffer = Buffer.alloc(0)
  let ended = false
  let wake = () => {}
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    wake()
  })
  socket.on('end', () => {
    ended = true
    wake()
  })
  const whole = () => buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE()
  const until = async (ready: () => boolean) => {
    const deadline = Date.now() + 5000
    while (!ready()) {
      if (Date.now() > deadline || socket.destroyed) {
        throw new Error('wire_timeout')
      }
      await new Promise<void>((settle) => {
        wake = settle
        setTimeout(settle, 50).unref()
      })
    }
  }
  const rawFrame = async () => {
    await until(() => ended || whole())
    if (!whole()) {
      throw new Error('wire_ended')
    }
    const size = 4 + buffer.readUInt32BE()
    const frame = buffer.subarray(0, size)
    buffer = buffer.subarray(size)
    return frame
  }
  return {
    send: (value: Record<string, unknown>) => {
      socket.write(frameBytes(value))
    },
    rawFrame,
    frame: async () =>
      JSON.parse((await rawFrame()).subarray(4).toString('utf8')) as Record<string, unknown>,
    /** The bytes left after the frames read, once the peer has ended its stream. */
    end: async () => {
      await until(() => ended)
      return buffer
    },
  }
}

/** A sealed session input for the guest, which validates the manifest it is sent. */
export function guestManifest(
  profile: 'shared-vm-agent/1' | 'shared-vm-agent/3' | 'synthetic-session/1',
  provider: Provider = 'claude',
) {
  const capture = manualInputFixture()
  const lot = capture.lots[0].id
  const media = emptyProcessingMedia(capture, lot)
  return sessionInputV6(
    sessionLotInputManifest(
      capture,
      lot,
      'research',
      { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
      profile === 'synthetic-session/1'
        ? { id: profile }
        : {
            id: profile,
            agent: {
              provider,
              authentication: profile === 'shared-vm-agent/3' ? 'subscription' : 'api_key',
              model: provider === 'codex' ? 'gpt-test-one' : 'claude-opus-5-5',
            },
            settingsRevision: '1',
          },
    ),
  )
}

/**
 * One request and reply through the provider proxy to the controlled provider. The connection
 * is the scope's from the start, and a connection closed without a reply fails the request.
 */
export async function viaProxy(scope: TestScope, port: number) {
  const socket = scope.socket(createConnection({ port, host: '127.0.0.1' }))
  try {
    socket.write('ping')
    return await new Promise<string>((resolve, reject) => {
      socket.once('data', (reply: Buffer) => resolve(String(reply)))
      socket.once('error', reject)
      socket.once('close', () => reject(new Error('proxy_closed_without_reply')))
    })
  } finally {
    socket.destroy()
  }
}

/** A temporary directory owned by `scope`, removed once its work and connections are done. */
async function scopedDirectory(scope: TestScope, prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  scope.resource(() => rm(root, { recursive: true, force: true }))
  return root
}

export type ControlledTurn = (proxyPort: number, events: string[]) => typeof nativeTurn

/**
 * The real tool worker entrypoint, listening, with a real provider proxy relaying to a controlled
 * provider and `turn` in place of the provider CLI. `events` records, in order, each frame the
 * worker writes, its end of the connection and the proxy's close; the turn may add its own.
 *
 * `scope` owns the worker from its start: its run is observed at once, a run still waiting for
 * its supervisor is cancelled in teardown, and the connection it accepts is the scope's.
 */
export async function toolWorkerListening(
  scope: TestScope,
  turn: ControlledTurn,
  provider: Provider,
  rawOutputHandshake?: boolean,
) {
  const root = await scopedDirectory(scope, 'turn-end-tool-worker-')
  const egressRoot = join(root, 'egress')
  await mkdir(egressRoot)
  const upstream = createNetServer((socket) => {
    scope.socket(socket)
    socket.on('data', () => socket.write('pong'))
    socket.on('error', () => {})
  })
  upstream.listen(join(egressRoot, provider + '.sock'))
  await once(upstream, 'listening')
  scope.resource(() => upstream.close())
  const port = await freePort()
  const proxy = await providerProxy(provider, { port, egressRoot })
  scope.resource(() => proxy.close())

  const events: string[] = []
  const server = createNetServer()
  let accepted = false
  server.on('connection', (socket: Socket) => {
    accepted = true
    scope.socket(socket)
    const write = socket.write.bind(socket) as (...args: unknown[]) => boolean
    const end = socket.end.bind(socket) as (...args: unknown[]) => Socket
    socket.write = ((chunk: Buffer, ...rest: unknown[]) => {
      events.push('frame ' + chunk.subarray(4).toString('utf8'))
      return write(chunk, ...rest)
    }) as typeof socket.write
    socket.end = ((...args: unknown[]) => {
      events.push('socket end')
      return end(...args)
    }) as typeof socket.end
  })
  const socketPath = join(root, 'worker.sock')
  server.listen(socketPath)
  await once(server, 'listening')
  scope.resource(() => server.close())
  // The worker waits for its one connection (`runToolWorker`); an error on its listener is the
  // only way to end that wait, so teardown cancels a worker that was never connected.
  scope.onRelease(() => {
    if (!accepted) {
      accepted = true
      server.emit('error', new Error('test_scope_cancelled: the worker was never connected'))
    }
  })

  const running = scope.start(
    runToolWorker({
      provider,
      delivery: 'file',
      server,
      proxy: {
        close: () => {
          events.push('proxy closed')
          return proxy.close()
        },
      },
      sessionsRoot: join(root, 'sessions'),
      runNative: turn(port, events),
      rawOutputHandshake,
    }),
  )
  return { socketPath, events, running, port }
}

/** The entrypoint as above, with the test as its supervisor, the command already sent. */
export async function toolWorker(
  scope: TestScope,
  turn: ControlledTurn,
  provider: Provider = 'claude',
) {
  const worker = await toolWorkerListening(scope, turn, provider)
  const supervisor = scope.socket(createConnection(worker.socketPath))
  await once(supervisor, 'connect')
  const peer = wire(supervisor)
  // The supervisor's command, as isolatedToolTurnAt sends it (tool-client.ts).
  peer.send({
    manifest: guestManifest('shared-vm-agent/3', provider),
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    opening: { text: 'Opening', instructions: 'Rules', tools: [] },
  })
  return { ...worker, peer, supervisor }
}

/** A promise with its resolver, to hold a controlled turn until the test lets it go. */
export function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

/** How long a paired fixture waits for its server to accept the guest's connection. */
const ACCEPT_WAIT_MS = 5_000

/**
 * A paired TLS server standing in for the coordinator, and a connected guest socket. Both ends
 * are the scope's from the moment they exist.
 */
export async function pairedGuestSocket(scope: TestScope, root: string) {
  const server = createServer({
    ...(await pairing(join(root, 'bench-coordinator'))),
    requestCert: true,
  })
  // TODO(#716): the accept wait and its timer aren't the scope's, so a failed handshake can
  // leave the timer running past teardown.
  const accepted = new Promise<TLSSocket>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('paired_accept_timeout')), ACCEPT_WAIT_MS)
    server.on('secureConnection', (socket: TLSSocket) => {
      scope.socket(socket)
      clearTimeout(timer)
      resolve(socket)
    })
  })
  // Observed now: a connection that fails first must not leave the wait unhandled.
  accepted.catch(() => {})
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  scope.resource(() => server.close())
  const socket = scope.socket(
    connect({
      ...(await pairing(join(root, 'bench-guest'))),
      port: (server.address() as AddressInfo).port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    }),
  )
  await once(socket, 'secureConnect')
  const coordinatorSocket = await accepted
  const coordinator = wire(coordinatorSocket)
  /** Closes the coordinator's end, as a coordinator that shuts down does. */
  const close = () => coordinatorSocket.destroy()
  return { socket, coordinator, close }
}

export async function guestRoot(scope: TestScope) {
  const root = await scopedDirectory(scope, 'turn-end-guest-')
  await pairedCertificates(root)
  await mkdir(join(root, 'sessions'))
  return root
}

/**
 * The plain guest's options for a turn under `root`. Its journal I/O is `scope`'s, so a record
 * still publishing after the turn reports, as one with no host deadline does, is joined in
 * teardown before its directory goes.
 */
export function guestOptions(scope: TestScope, root: string) {
  return {
    journalFiles: scopedFiles(scope),
    provider: undefined,
    isolated: false,
    reapProof: false,
    sessionsRoot: join(root, 'sessions'),
    reapPath: join(root, 'reap'),
    policyPath: join(root, 'policy.json'),
  }
}

/**
 * The time a coordinator says it has left, sent beside a guest's command or probe
 * (`DEADLINE_FIELD`, coordinator.ts). Without it the guest neither waits for nor reads a record.
 */
export const HOST_BUDGET = { deadline_ms: 30_000 }

/**
 * The greeting a real plain guest sends (guest-turn.ts, `serveGuestTurn`), configured for
 * `provider`'s subscription or, without one, the API-key route. A `legacy` guest, from before
 * journal detail, sends it without `deadline_ms`. Fields the guest leaves undefined are absent,
 * as JSON drops them. `the fixture greeting is the real guest's` pins it to the guest.
 */
export function guestGreeting(provider?: Provider, { legacy = false } = {}) {
  return {
    reapProof: false,
    ready: protocol,
    terminalProbe: true,
    builtinTools: false,
    evidenceFiles: false,
    turnPolicy: false,
    claudeSubscription: provider === 'claude',
    codexSubscription: provider === 'codex',
    providerStatus: true,
    modelCatalog: true,
    credentialCommands: true,
    raw_output: true,
    ...(legacy ? {} : { deadline_ms: true }),
  }
}

/** The runner sets a turn's capture cutoff this long before its deadline (session-runner.ts, `RAW_OUTPUT_CUTOFF_RESERVE_MS`). */
export const RUNNER_CUTOFF_RESERVE_MS = 2_000

/** The capture cutoff a coordinator sends beside `HOST_BUDGET`, as the runner sets it. */
export const HOST_CAPTURE = { cutoff_ms: HOST_BUDGET.deadline_ms - RUNNER_CUTOFF_RESERVE_MS }

export const TIMING = {
  toolWorkerPeerWaitMs: 1500,
  peerWaitMs: 1500,
  startupHoldMs: 5000,
  startupWaitMs: 5000,
  startedIdleMs: 1000,
}

/** The real coordinator's bridge; it and every guest connection to it are the scope's. */
export async function bridgeFixture(scope: TestScope) {
  const root = await scopedDirectory(scope, 'turn-end-bridge-')
  await pairedCertificates(root)
  const port = await freePort()
  const bridge = await startSessionBridge(
    join(root, 'bench-coordinator'),
    port,
    { protectedHosts: [] },
    undefined,
    undefined,
    TIMING,
  )
  scope.resource(() => bridge.close())

  /** A paired subscription guest that has greeted; `terminalProbe` makes it a prober. */
  const guest = async (
    terminalProbe: boolean,
    provider: Provider = 'claude',
    greeting: Record<string, unknown> = {},
  ) => {
    const socket: TLSSocket = scope.socket(
      connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      }),
    )
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({
      ready: protocol,
      [`${provider}Subscription`]: true,
      terminalProbe,
      ...greeting,
    })
    return { socket, frames }
  }

  /** A paired connection to the bridge, for a real guest handler to greet on. */
  const connectGuest = async () => {
    const socket: TLSSocket = scope.socket(
      connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      }),
    )
    await once(socket, 'secureConnect')
    return socket
  }

  return { bridge, guest, connectGuest }
}

export const coordinatorTurn = {
  instructions: 'i',
  text: 't',
  tools: [],
  toolUrl: 'http://127.0.0.1:1',
  capability: 'c',
  onStarted: async () => {},
} as unknown as SessionTurn

export function coordinatorContext(provider: Provider = 'claude'): SessionDriverContext {
  return {
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    manifest: {
      profile_id: 'shared-vm-agent/1',
      agent: { provider, authentication: 'subscription', model: 'haiku' },
    } as unknown as SessionDriverContext['manifest'],
    cwd: '/unused',
    signal: AbortSignal.timeout(10_000),
    // The turn's deadline, which the coordinator tells a guest that offers `deadline_ms`.
    deadline: performance.now() + 10_000,
    recordChild: async () => {},
  }
}
