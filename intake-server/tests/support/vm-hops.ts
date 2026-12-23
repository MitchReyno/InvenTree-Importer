// Each VM hop's real endpoints with the test in place of its peer: the tool worker with a
// controlled turn, the guest's turn handler on a paired TLS socket, and raw frame I/O.
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer as createNetServer, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, createServer, type TLSSocket } from 'node:tls'
import type { AddressInfo } from 'node:net'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from './vm-pairing.ts'
import {
  emptyProcessingMedia,
  manualInputFixture,
  stageLeadInputFixture,
} from './processing-input.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { sessionInputV6, sessionLotInputManifest } from '#/processing/session-input.ts'
import { runToolWorker } from '#/agents/shared-vm/turns/worker-turn.ts'
import { startGuestProvider } from '#/agents/shared-vm/provider-proxy.ts'
import type { nativeTurn } from '#/agents/shared-vm/turns/native-turn.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { captureLogs } from './logs.ts'
import { providerRoute, turnCredential, type LaneBinding } from '#/agents/shared-vm/lane-binding.ts'
import { DEFAULT_VERSION as FIXTURE_VERSION, FakeKeeper, laneRelay } from './vm-lanes.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'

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

/**
 * A sealed session input for the guest, which validates the manifest it is sent: a `/7` Examine
 * lead for the VM stage profile, a `/6` lot for the others.
 */
export function guestManifest(
  profile: 'shared-vm-agent/1' | 'shared-vm-agent/4' | 'synthetic-session/1',
  provider: Provider = 'claude',
): SessionDriverContext['manifest'] {
  const model = provider === 'codex' ? 'gpt-test-one' : 'claude-opus-5-5'
  if (profile === 'shared-vm-agent/4') {
    return stageLeadInputFixture({ provider, authentication: 'subscription', model })
  }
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
        ? { id: profile, web: { public_pages: false, prefer_datasheets: false } }
        : {
            id: profile,
            agent: { provider, authentication: 'api_key', model },
            settingsRevision: '1',
            web: { public_pages: false, prefer_datasheets: false },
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

/** A real provider proxy and a disposable upstream socket for one guest. */
export async function controlledProxy(
  t: TestHooks,
  provider: Provider,
  authentication: 'subscription' | 'api_key' = 'subscription',
) {
  const root = await mkdtemp(join(tmpdir(), 'egress-'))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  const egressRoot = join(root, 'egress')
  await mkdir(egressRoot)
  const upstream = createNetServer((socket) => {
    socket.on('data', () => socket.write('pong'))
    socket.on('error', () => {})
  })
  upstream.listen(join(egressRoot, provider + '.sock'))
  await once(upstream, 'listening')
  testCleanup(t).after(() => upstream.close())
  const port = await freePort()
  const env =
    authentication === 'api_key'
      ? { INTAKE_VM_API_KEY_PROVIDER: provider }
      : {
          [provider === 'codex' ? 'INTAKE_VM_CODEX_SUBSCRIPTION' : 'INTAKE_VM_CLAUDE_SUBSCRIPTION']:
            '1',
        }
  const { proxy, selected } = await startGuestProvider(env, { port, egressRoot })
  if (!proxy || selected?.provider !== provider || selected.authentication !== authentication)
    throw new Error('wrong_guest_proxy')
  testCleanup(t).after(() => proxy.close())

  return { proxy, port }
}

export type ControlledTurn = (proxyPort: number, events: string[]) => typeof nativeTurn

/**
 * The real tool worker entrypoint, listening, with a real provider proxy relaying to a controlled
 * provider and `turn` in place of the provider CLI. `events` records, in order, each frame the
 * worker writes, its end of the connection and the proxy's close; the turn may add its own.
 */
export async function toolWorkerListening(
  t: TestHooks,
  turn: ControlledTurn,
  provider: Provider,
  rawOutputHandshake?: boolean,
  authentication: 'subscription' | 'api_key' = 'subscription',
  lane: LaneBinding = {
    route: providerRoute(provider, authentication),
    selector: 'default',
    version_id: '1'.repeat(32),
    run_id: randomUUID(),
    credential_missing: false,
  },
) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-tool-worker-'))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  const { proxy, port } = await controlledProxy(t, provider, authentication)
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
  testCleanup(t).after(() => server.close())

  const credential = turnCredential(lane)
  const running = runToolWorker({
    credential,
    authentication,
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
  return { socketPath, events, running, port, proxy, credential }
}

/** The entrypoint as above, with the test as its supervisor, the command already sent. */
export async function toolWorker(
  t: TestHooks,
  turn: ControlledTurn,
  provider: Provider = 'claude',
) {
  const worker = await toolWorkerListening(t, turn, provider)
  const supervisor = createConnection(worker.socketPath)
  testCleanup(t).after(() => supervisor.destroy())
  await once(supervisor, 'connect')
  const peer = wire(supervisor)
  // The supervisor's command, as isolatedToolTurnAt sends it (tool-client.ts).
  peer.send({
    credential: worker.credential,
    manifest: guestManifest('shared-vm-agent/4', provider),
    identity: { attemptId: randomUUID(), turn: '1', lineage: randomUUID() },
    opening: { text: 'Opening', instructions: 'Rules', tools: [] },
  })
  return { ...worker, peer, supervisor }
}

/** A paired TLS server standing in for the coordinator, and a connected guest socket. */
export async function pairedGuestSocket(t: TestHooks, root: string) {
  const accepted: TLSSocket[] = []
  const server = createServer({
    ...(await pairing(join(root, 'bench-coordinator'))),
    requestCert: true,
  })
  server.on('secureConnection', (socket) => accepted.push(socket))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  testCleanup(t).after(() => server.close())
  const socket = connect({
    ...(await pairing(join(root, 'bench-guest'))),
    port: (server.address() as AddressInfo).port,
    host: '127.0.0.1',
    servername: 'bench-coordinator',
  })
  testCleanup(t).after(() => socket.destroy())
  await once(socket, 'secureConnect')
  while (!accepted.length) {
    await new Promise((settle) => setTimeout(settle, 10))
  }
  const coordinator = wire(accepted[0])
  testCleanup(t).after(() => accepted[0].destroy())
  /** Closes the coordinator's end, as a coordinator that shuts down does. */
  const close = () => accepted[0].destroy()
  return { socket, coordinator, close }
}

export async function guestRoot(t: TestHooks) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-guest-'))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  await mkdir(join(root, 'sessions'))
  return root
}

/** The lane a guest of the general route was started for, with nothing to mount. */
export const GUEST_LANE: LaneBinding = {
  selector: 'default',
  route: 'none',
  version_id: null,
  run_id: '0f8fad5b-d9cb-469f-a165-70867728950e',
  credential_missing: false,
}

export function guestCredential(route: LaneBinding['route'] = 'claude-key') {
  return { route, version_id: route === 'none' ? null : FIXTURE_VERSION, run_id: GUEST_LANE.run_id }
}

export const GUEST_CREDENTIAL = guestCredential()

export function guestOptions(root: string, route: LaneBinding['route'] = 'claude-key') {
  const provider: Provider | undefined =
    route === 'none' ? undefined : route.startsWith('claude') ? 'claude' : 'codex'
  return {
    provider,
    isolated: false,
    reapProof: false,
    sessionsRoot: join(root, 'sessions'),
    reapPath: join(root, 'reap'),
    policyPath: join(root, 'policy.json'),
    lane: { ...GUEST_LANE, ...guestCredential(route) },
  }
}

export const TIMING = {
  toolWorkerPeerWaitMs: 1500,
  peerWaitMs: 1500,
  startupHoldMs: 5000,
  startupWaitMs: 5000,
  startedIdleMs: 1000,
}

export async function bridgeFixture(t: TestHooks) {
  const root = await mkdtemp(join(tmpdir(), 'turn-end-bridge-'))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  await mkdir(join(root, 'runs'))
  const keeper = new FakeKeeper(join(root, 'runs'))
  keeper.versions.add(FIXTURE_VERSION)
  keeper.defaults.claude = FIXTURE_VERSION
  keeper.defaults.codex = FIXTURE_VERSION
  const port = await freePort()
  const log = captureLogs(t)
  const bridge = await startSessionBridge(
    join(root, 'bench-coordinator'),
    port,
    { protectedHosts: [] },
    undefined,
    undefined,
    TIMING,
  )
  testCleanup(t).after(() => bridge.close())

  const relay = laneRelay(t, { port, root, keeper })

  /**
   * A paired subscription guest offered on a plain lane of `provider`; `terminalProbe` makes it a
   * prober. Its `greeted` resolves once a turn or probe has started it and it has greeted, so
   * await that only after starting what asks for it.
   */
  const guest = async (
    terminalProbe: boolean,
    provider: Provider = 'claude',
    greeting: Record<string, unknown> = {},
  ) => {
    const offered = await relay.offer(provider, 'plain')
    const greeted = offered.started.then(async (started) => {
      const socket: TLSSocket = started.socket
      testCleanup(t).after(() => socket.destroy())
      const frames = new Frames(socket)
      await frames.send({
        ready: protocol,
        [`${provider}Subscription`]: true,
        terminalProbe,
        lane: started.binding,
        ...greeting,
      })
      return { socket, frames, binding: started.binding }
    })
    greeted.catch(() => undefined)
    return { greeted }
  }

  return { bridge, guest, log }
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
    recordChild: async () => {},
  }
}
