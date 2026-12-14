// Each VM hop's real endpoints with the test in place of its peer: the tool worker with a
// controlled turn, the guest's turn handler on a paired TLS socket, and raw frame I/O.
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { connect, createServer, type TLSSocket } from 'node:tls'
import type { AddressInfo } from 'node:net'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from './vm-pairing.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import type { LaneBinding } from '#/agents/shared-vm/lane-binding.ts'
import {
  DEFAULT_VERSION as FIXTURE_VERSION,
  FakeKeeper,
  laneRelay,
  type LaneRoute,
} from './vm-lanes.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import type { TestScope } from './test-scope.ts'
import { scopedFiles } from './detail-clock.ts'
import { scopedDirectory, wire, type Provider } from './vm-wire.ts'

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

/** The lane a guest of the general route was started for, with nothing to mount. */
export const GUEST_LANE: LaneBinding = {
  selector: 'default',
  route: 'none',
  version_id: null,
  run_id: '0f8fad5b-d9cb-469f-a165-70867728950e',
  credential_missing: false,
}

/** What a command to a guest on `GUEST_LANE` names, as the coordinator copies it from the greeting. */
export const GUEST_CREDENTIAL = { route: 'none', version_id: null, run_id: GUEST_LANE.run_id }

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
    lane: GUEST_LANE,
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
 * as JSON drops them. It leaves out the lane, which `bridgeFixture`'s guest greets with from the
 * lane it was started on. `the fixture greeting is the real guest's` pins it to the guest.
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
  await mkdir(join(root, 'runs'))
  const keeper = new FakeKeeper(join(root, 'runs'))
  keeper.versions.add(FIXTURE_VERSION)
  keeper.defaults.claude = FIXTURE_VERSION
  keeper.defaults.codex = FIXTURE_VERSION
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

  const relay = laneRelay({ after: (dispose) => scope.resource(dispose) }, { port, root, keeper })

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
    // A greeting that turns the subscription off is the API-key route's guest, on its own lane.
    const route = greeting[`${provider}Subscription`] === false ? 'none' : provider
    const offered = await relay.offer(route, 'plain')
    const greeted = offered.started.then(async (started) => {
      const socket: TLSSocket = scope.socket(started.socket)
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

  /**
   * A plain lane of `route` offered for a real guest handler: `started` resolves with its
   * connection and lane once a turn or probe starts it, for the handler to serve with that lane.
   */
  const realLane = async (route: LaneRoute) => {
    const offered = await relay.offer(route, 'plain')
    const started = offered.started.then(({ socket, binding }) => ({
      socket: scope.socket(socket),
      binding,
    }))
    started.catch(() => undefined)
    return { started }
  }

  return { bridge, guest, realLane }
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
