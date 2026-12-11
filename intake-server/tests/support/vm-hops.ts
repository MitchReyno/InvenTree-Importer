// Each VM hop's real endpoints with the test in place of its peer: the tool worker with a
// controlled turn, the guest's turn handler on a paired TLS socket, and raw frame I/O.
import type { TestContext } from 'node:test'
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
import { freePort } from './manual-process.ts'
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

/** One request and reply through the provider proxy to the controlled provider. */
export async function viaProxy(port: number) {
  const socket = createConnection({ port, host: '127.0.0.1' })
  try {
    socket.write('ping')
    const [reply] = (await once(socket, 'data')) as [Buffer]
    return String(reply)
  } finally {
    socket.destroy()
  }
}

export type ControlledTurn = (proxyPort: number, events: string[]) => typeof nativeTurn

/**
 * The real tool worker entrypoint, listening, with a real provider proxy relaying to a controlled
 * provider and `turn` in place of the provider CLI. `events` records, in order, each frame the
 * worker writes, its end of the connection and the proxy's close; the turn may add its own.
 */
export async function toolWorkerListening(
  t: TestContext,
  turn: ControlledTurn,
  provider: Provider,
  rawOutputHandshake?: boolean,
) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-tool-worker-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const egressRoot = join(root, 'egress')
  await mkdir(egressRoot)
  const upstream = createNetServer((socket) => {
    socket.on('data', () => socket.write('pong'))
    socket.on('error', () => {})
  })
  upstream.listen(join(egressRoot, provider + '.sock'))
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  const port = await freePort()
  const proxy = await providerProxy(provider, { port, egressRoot })
  t.after(() => proxy.close())

  const events: string[] = []
  const server = createNetServer()
  server.on('connection', (socket: Socket) => {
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
  t.after(() => server.close())

  const running = runToolWorker({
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
  })
  return { socketPath, events, running, port }
}

/** The entrypoint as above, with the test as its supervisor, the command already sent. */
export async function toolWorker(
  t: TestContext,
  turn: ControlledTurn,
  provider: Provider = 'claude',
) {
  const worker = await toolWorkerListening(t, turn, provider)
  const supervisor = createConnection(worker.socketPath)
  t.after(() => supervisor.destroy())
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

/** A paired TLS server standing in for the coordinator, and a connected guest socket. */
export async function pairedGuestSocket(t: TestContext, root: string) {
  const accepted: TLSSocket[] = []
  const server = createServer({
    ...(await pairing(join(root, 'bench-coordinator'))),
    requestCert: true,
  })
  server.on('secureConnection', (socket) => accepted.push(socket))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const socket = connect({
    ...(await pairing(join(root, 'bench-guest'))),
    port: (server.address() as AddressInfo).port,
    host: '127.0.0.1',
    servername: 'bench-coordinator',
  })
  t.after(() => socket.destroy())
  await once(socket, 'secureConnect')
  while (!accepted.length) {
    await new Promise((settle) => setTimeout(settle, 10))
  }
  const coordinator = wire(accepted[0])
  t.after(() => accepted[0].destroy())
  /** Closes the coordinator's end, as a coordinator that shuts down does. */
  const close = () => accepted[0].destroy()
  return { socket, coordinator, close }
}

export async function guestRoot(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-guest-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  await mkdir(join(root, 'sessions'))
  return root
}

export function guestOptions(root: string) {
  return {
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

export async function bridgeFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-bridge-'))
  t.after(() => rm(root, { recursive: true, force: true }))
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
  t.after(() => bridge.close())

  /** A paired subscription guest that has greeted; `terminalProbe` makes it a prober. */
  const guest = async (
    terminalProbe: boolean,
    provider: Provider = 'claude',
    greeting: Record<string, unknown> = {},
  ) => {
    const socket: TLSSocket = connect({
      ...(await pairing(join(root, 'bench-guest'))),
      port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    t.after(() => socket.destroy())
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
    const socket: TLSSocket = connect({
      ...(await pairing(join(root, 'bench-guest'))),
      port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    t.after(() => socket.destroy())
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
