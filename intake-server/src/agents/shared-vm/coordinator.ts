import { holdForReleases } from '#/agents/tools/release-hold.ts'
import { clock, sleep, timeoutSignal } from '#/time/clock.ts'
import {
  evidenceFormatHeader,
  requireReleasedView,
  TurnEvidenceReleases,
} from './evidence/evidence-release.ts'
import { evidenceRequest } from './evidence/evidence-request.ts'
import { checkServerIdentity, createServer, type TLSSocket } from 'node:tls'
import { createServer as createTcpServer, type Socket } from 'node:net'
import { once } from 'node:events'
import type {
  SessionDriver,
  SessionDriverContext,
} from '#/agents/session/session-runner.service.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import {
  coordinatorEvidenceReplyLimit,
  Frames,
  RunnerFrameError,
  protocol,
  readBounded,
} from './frames.ts'
import { SessionCapacityUnavailable, type SessionTurn } from '#/agents/session/session-adapters.ts'
import { MAX_SESSION_SLOTS } from '#/agents/session/slots.service.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import {
  dropReporter,
  readFinalFrame,
  readProbeAnswer,
  turnEndError,
  type TurnEnd,
} from './turns/turn-end.ts'
import {
  deliveryFailure,
  INBOX_READ_FAILED,
  readRefusal,
  speaksTurnFaults,
  stoppedTurnInterruption,
  TURN_FAULTS_FIELD,
  TURN_FAULTS_VERSION,
  turnInterruption,
} from './turns/turn-faults.ts'
import { log } from '#/events/log.ts'
import { awaitTrailer, RAW_OUTPUT_FIELD, remainingMs, trailerSource } from './raw-output-trailer.ts'
import {
  LaneOffers,
  laneStart,
  LaneWaiter,
  MAX_OFFER_BYTES,
  offerRoute,
  outdatedOfferRoute,
  peerKey,
} from './lane-offers.ts'
import {
  isVersionId,
  laneBinding,
  providerRoute,
  commandCredential,
  turnCredential,
  type LaneBinding,
  type LaneSelector,
} from './lane-binding.ts'
import { guestRoute, reapCommand, routeKey, type GuestRoute } from './guest-route.ts'
import { StartupGate } from './startup-gate.ts'
import {
  launchFields,
  newGuestLaunch,
  newSampleId,
  startedBy,
  timingEvent,
  type GuestAsker,
  type GuestLaunch,
} from './turns/turn-timing.ts'
import { reportedMemory, vmTurnCapacity } from './turns/turn-capacity.ts'
import { pairing } from './pair.ts'
import { settled } from '#/events/settled.ts'
import { outdatedGuestService, type GuestService } from './guest-services.ts'
import { STATUS_PROTOCOL, type StatusProvider } from './provider-status.ts'
import { COMMAND_PROTOCOL } from './credentials/credential-command.ts'
import { CATALOG_PROTOCOL } from './model-catalog.ts'
import { MAX_PEERS, MAX_TURN_PEERS } from './bridge/limits.ts'
import { BridgePeers, type BeginObservation } from './bridge/peers.ts'
import { serviceProvider } from './bridge/greeting.ts'
import { STATUS_TIMING, StatusService, type StatusTiming } from './bridge/status-service.ts'
import { CATALOG_TIMING, CatalogService, type CatalogTiming } from './bridge/catalog-service.ts'
import { CommandService } from './bridge/command-service.ts'

export type {
  BridgeProviderStatuses,
  BridgeStatusUnknownReason,
  CodexBridgeStatus,
  StatusTiming,
} from './bridge/status-service.ts'
export type { BridgeCatalogAnswer, CatalogTiming } from './bridge/catalog-service.ts'
export type { BridgeCommandAnswer } from './bridge/command-service.ts'

export interface SessionBridgeOptions {
  commandAvailable?: () => void
  /** Allocate the observation order at send time, before replies can cross. */
  beginObservation?: BeginObservation
  /** Resolve after waiting for startup. Null means the user removed this credential. */
  selectVersion?: (kind: {
    provider: 'claude' | 'codex'
    authentication: 'api_key' | 'subscription'
  }) => Promise<string | null | undefined>
  /** `INTAKE_VM_EVIDENCE_IMAGE`; `original` lifts the evidence reply limit. */
  evidenceImage?: 'original' | 'preview'
  /** Hosts each tool turn's egress proxy refuses; see `bridgeProtectedHosts`. */
  protectedHosts: readonly string[]
  /** How long a turn's next tool request waits for a `/7` photo release to commit. */
  releaseHoldMs?: number
}

/**
 * How long a turn waits for a free connection of its route, how long one turn's start may hold
 * the startup gate and how long a turn waits for the gate.
 */
export interface TurnTiming {
  toolWorkerPeerWaitMs: number
  peerWaitMs: number
  startupHoldMs: number
  startupWaitMs: number
  /** How long a guest started for a waiter that has gone may sit idle before it is closed. */
  startedIdleMs: number
  /** One budget for all attempts to read a lost terminal result. */
  journalProbeMs?: number
  /** Time reserved for relay cleanup after a start fails before greeting. */
  startedTeardownMs?: number
}

const TURN_TIMING: TurnTiming = {
  // A tool relay starts its provider tunnel, worker and paired supervisor for each new connection.
  toolWorkerPeerWaitMs: 45_000,
  peerWaitMs: 15_000,
  // The connection wait, the CLI's 45 s admission and a margin.
  startupHoldMs: 120_000,
  // Behind at most a few starts, each bounded by the hold; past it the turn is requeued.
  startupWaitMs: 180_000,
  startedIdleMs: 30_000,
}

/** Open lane offers the coordinator keeps; each relay holds one. */
const MAX_LANE_OFFERS = MAX_SESSION_SLOTS
/** How long a relay has to write its whole offer line. */
const OFFER_LINE_MS = 5_000
/**
 * How long no guest starts after one closed before it was admitted, covering the relay's removal
 * of a guest still starting its containers on the shared VM.
 */
const STARTED_TEARDOWN_MS = 30_000
/** How long a journal probe may take, its guest's start on demand included, as a turn's wait. */
const JOURNAL_PROBE_MS = 45_000
/**
 * How long a probe waits after an ask that did not confirm before it asks the next relay.
 * A receipt already written is still seen on that next ask. An error that returns at once must
 * not start a guest on every iteration of the budget.
 */
const PROBE_RETRY_PAUSE_MS = 1_000
/** The first byte of a TLS handshake record: a guest, status or catalogue connection. */
const TLS_HANDSHAKE = 0x16

/**
 * A guest connection accepts exactly one session turn. The capability stays on the host. Without
 * `options` the bridge refuses tool turns, whose egress needs the deployment's protected hosts.
 */
export async function startSessionBridge(
  directory: string,
  port: number,
  options?: SessionBridgeOptions,
  statusTiming: StatusTiming = STATUS_TIMING,
  catalogTiming: CatalogTiming = CATALOG_TIMING,
  turnTiming: TurnTiming = TURN_TIMING,
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('invalid_bridge_port')
  }
  const evidenceReplyMaxBytes = coordinatorEvidenceReplyLimit(options?.evidenceImage ?? 'preview')
  const reportDrop = dropReporter()
  const idle = new Map<TLSSocket, Frames>()
  // Guests that send a turn's raw output record after its final frame when asked.
  const trailerPeers = new WeakSet<TLSSocket>()
  // Guests that say why they refuse, and that take a failed inbox read as a reply.
  const faultPeers = new WeakSet<TLSSocket>()
  // Turn connections that reached the idle pool and are still open, idle or busy.
  const admittedTurns = new Set<TLSSocket>()
  // Turn connections ever admitted per route, so a waiter sees one that came and went unsampled.
  const routeAdmissions = new Map<string, number>()
  const rich = new WeakSet<TLSSocket>()
  const reapPeers = new WeakSet<TLSSocket>()
  const probePeers = new WeakSet<TLSSocket>()
  const providerRoutes = new WeakMap<TLSSocket, string>()
  const peers = new BridgePeers()
  const turnSockets = new Set<TLSSocket>()
  const offers = new LaneOffers(
    MAX_LANE_OFFERS,
    turnTiming.startedTeardownMs ?? STARTED_TEARDOWN_MS,
  )
  // Each admitted turn connection's lane: the waiter it was started for and what its guest mounted.
  const lanes = new WeakMap<TLSSocket, { waiter: LaneWaiter; binding: LaneBinding }>()
  // Routes already reported for an outdated relay or guest during this coordinator's lifetime.
  const outdatedLanes = new Set<string>()
  // Guests asked for on a lane offer, by peer, until the offer's connection closes.
  const launches = new Map<string, GuestLaunch>()
  // The launch behind each admitted turn connection; one without came from an older relay.
  const turnLaunch = new WeakMap<TLSSocket, GuestLaunch>()
  const startupGate = new StartupGate(turnTiming.startupHoldMs)
  // The VM's memory as the latest turn greeting reported it; an older guest reports none.
  let vmMemory: number | undefined
  let loggedCapacity: number | undefined
  // Closing the bridge ends every wait for a peer, so a stopping worker isn't held by one.
  const closing = new AbortController()
  // Only `close` ends the bridge's life; `endProofWaits` leaves turns that haven't started alone.
  const lifetime = new AbortController()
  const statusService = new StatusService(peers, statusTiming, options)
  const catalogService = new CatalogService(peers, catalogTiming, closing)
  const commandService = new CommandService(peers, closing, options)
  const services: Record<GuestService, { markOutdated(provider: StatusProvider): void }> = {
    status: statusService,
    catalog: catalogService,
    command: commandService,
  }
  const server = createServer(
    { ...(await pairing(directory)), requestCert: true },
    settled(
      async (socket: TLSSocket) => {
        if (
          !socket.authorized ||
          checkServerIdentity('bench-guest', socket.getPeerCertificate()) ||
          peers.size >= MAX_PEERS
        ) {
          socket.destroy()
          return
        }
        peers.admit(socket, (closed) => {
          turnSockets.delete(closed)
          admittedTurns.delete(closed)
          idle.delete(closed)
          statusService.forget(closed)
          catalogService.forget(closed)
          commandService.forget(closed)
        })
        socket.on('error', () => socket.destroy())
        socket.setTimeout(60_000, () => socket.destroy())
        // Started from a lane offer for one waiter: it counts as starting until it is admitted
        // or closes.
        const peer = peerKey(socket)
        const startedFor = offers.startedFor(peer)
        try {
          const frames = new Frames(socket)
          const greeting = await frames.read()
          const outdatedService = outdatedGuestService(greeting.ready)
          if (outdatedService) {
            refuseOutdatedPeer(outdatedService, greeting)
          }
          if (greeting.ready === STATUS_PROTOCOL) {
            statusService.admit(socket, frames, greeting)
            return
          }
          if (greeting.ready === CATALOG_PROTOCOL) {
            catalogService.admit(socket, frames, greeting)
            return
          }
          if (greeting.ready === COMMAND_PROTOCOL) {
            commandService.admit(socket, frames, greeting)
            return
          }
          // Status connections have their own allowance, so they never take a turn's place.
          if (turnSockets.size >= MAX_TURN_PEERS) {
            throw new Error('runner_capacity')
          }
          turnSockets.add(socket)
          if (
            greeting.reapProof === true &&
            greeting.builtinTools === true &&
            greeting.terminalProbe === true
          ) {
            reapPeers.add(socket)
          }
          if (greeting.terminalProbe === true) {
            probePeers.add(socket)
          }
          if (greeting[RAW_OUTPUT_FIELD] === true) {
            trailerPeers.add(socket)
          }
          if (speaksTurnFaults(greeting[TURN_FAULTS_FIELD])) {
            faultPeers.add(socket)
          }
          // A turn greeting's service flags say nothing about support: each service's own
          // connection decides it.
          const keyProvider = greeting.apiKeyProvider
          if (keyProvider !== undefined) {
            if (
              (keyProvider !== 'claude' && keyProvider !== 'codex') ||
              greeting.claudeSubscription === true ||
              greeting.codexSubscription === true
            ) {
              throw new Error('runner_lane_mismatch')
            }
            providerRoutes.set(socket, providerRoute(keyProvider, 'api_key'))
          }
          if (greeting.claudeSubscription === true && greeting.codexSubscription === true) {
            throw new Error('runner_lane_mismatch')
          }
          if (greeting.claudeSubscription === true) {
            providerRoutes.set(socket, 'claude')
          }
          if (greeting.codexSubscription === true) {
            providerRoutes.set(socket, 'codex')
          }
          if (greeting.builtinTools === true) {
            // An older tool-worker supervisor would ignore protected_hosts and the sealed web
            // setting, so it never receives a command.
            if (greeting.turnPolicy !== true) {
              throw new Error('runner_turn_policy_unsupported')
            }
            if (greeting.evidenceRelease !== 1 || greeting.evidenceFiles !== true) {
              throw new Error('runner_evidence_release_unsupported')
            }
            rich.add(socket)
          }
          if (greeting.ready !== protocol) {
            throw new Error('runner_protocol_mismatch')
          }
          // Only a guest started from an offer, greeting with that offer's lane, is a turn peer.
          const binding = boundLane(socket, greeting, startedFor)
          socket.setTimeout(0) // The greeting deadline ends once the peer is admitted.
          // Only an admitted guest's report counts, so a refused greeting changes no capacity.
          noteMemory(greeting.memoryBytes)
          admittedTurns.add(socket)
          const key = socketRouteKey(socket)
          routeAdmissions.set(key, (routeAdmissions.get(key) ?? 0) + 1)
          lanes.set(socket, { waiter: startedFor!, binding })
          idle.set(socket, frames)
          const launch = launches.get(peer)
          if (launch) {
            turnLaunch.set(socket, launch)
            timingEvent('vm_guest_greeted', launchFields(launch))
          }
          offers.admitted(peer)
          // Nobody else may use it, so a guest whose waiter has gone is closed at once.
          if (startedFor!.left) {
            socket.destroy()
            return
          }
          closeIfUnclaimed(socket)
        } catch {
          socket.destroy()
        }
      },
      // A failure the handler did not catch drops this peer, not the coordinator.
      (_error, socket) => socket.destroy(),
    ),
  )

  /**
   * The lane a turn greeting names, checked against the offer it arrived on: the connection must
   * have been started from an offer, and the guest must name that start line's selector and the
   * offer's route, with a mount its selector can give. A greeting without a lane is an older
   * guest image's, reported once and refused.
   */
  function boundLane(
    socket: TLSSocket,
    greeting: Record<string, unknown>,
    startedFor: LaneWaiter | undefined,
  ) {
    if (!startedFor) {
      throw new Error('runner_lane_unbound')
    }
    if (greeting.lane === undefined) {
      noteOutdatedLane(startedFor.route, 'greeting')
      throw new Error('runner_lane_outdated')
    }
    const binding = laneBinding(greeting.lane)
    const [route] = startedFor.route.split(':')
    if (binding.selector !== startedFor.selector || binding.route !== route) {
      throw new Error('runner_lane_mismatch')
    }
    if (socketRouteKey(socket) !== startedFor.route) {
      throw new Error('runner_lane_mismatch')
    }
    return binding
  }

  /** Reports once per route that its relay or guest is from before lanes were bound. */
  function noteOutdatedLane(route: string, seen: 'offer' | 'greeting') {
    if (outdatedLanes.has(route)) {
      return
    }
    outdatedLanes.add(route)
    log.warn({ event: 'vm_lane_outdated', route, seen })
  }

  /** Keeps the latest turn greeting's memory report and logs a change in the VM's capacity. */
  function noteMemory(value: unknown) {
    vmMemory = reportedMemory(value)
    const capacity = vmTurnCapacity(vmMemory)
    if (capacity !== loggedCapacity) {
      loggedCapacity = capacity
      const memoryMib = vmMemory === undefined ? null : Math.round(vmMemory / 1024 / 1024)
      log.info({ event: 'vm_turn_capacity', memory_mib: memoryMib, turns: capacity })
    }
  }

  /** A guest started for a waiter that has since gone doesn't stay up holding its containers. */
  function closeIfUnclaimed(socket: TLSSocket) {
    const cancelTimer = clock.after(
      turnTiming.startedIdleMs,
      () => {
        if (idle.has(socket)) {
          socket.destroy()
        }
      },
      { unref: true },
    )
    socket.once('close', cancelTimer)
  }

  /** A service connection on an earlier protocol marks its provider's service outdated and is refused. */
  function refuseOutdatedPeer(service: GuestService, greeting: Record<string, unknown>): never {
    services[service].markOutdated(serviceProvider(greeting))
    throw new Error('runner_service_outdated')
  }

  const transports = new Set<Socket>()

  /**
   * Reads a connection's first bytes: TLS goes to the TLS server as it arrived, and a relay's
   * lane offer is kept until a turn or probe of its route needs a guest.
   */
  function sniff(socket: Socket) {
    let buffered = Buffer.alloc(0)

    const refuse = () => {
      done()
      socket.destroy()
    }

    const cancelTimer = clock.after(OFFER_LINE_MS, refuse)

    const done = () => {
      cancelTimer()
      socket.off('data', read)
    }

    const read = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      if (buffered[0] === TLS_HANDSHAKE) {
        done()
        socket.pause()
        socket.unshift(buffered)
        server.emit('connection', socket)
        return
      }
      const end = buffered.indexOf(0x0a)
      if (end < 0) {
        if (buffered.length > MAX_OFFER_BYTES) {
          refuse()
        }
        return
      }
      done()
      const line = buffered.subarray(0, end).toString('latin1')
      const route = offerRoute(line)
      const outdated = outdatedOfferRoute(line)
      if (outdated) {
        // An older relay: no lane of it is admitted, so its turns wait as for a VM not ready.
        noteOutdatedLane(outdated, 'offer')
      }
      // Nothing may follow the offer until the coordinator asks for its guest.
      if (!route || buffered.length > end + 1 || offers.size >= offers.limit) {
        socket.destroy()
        return
      }
      socket.on('data', refuseEarlyBytes)
      offers.add(route, socket)
    }

    const refuseEarlyBytes = () => socket.destroy()

    socket.on('data', read)
  }

  /**
   * Asks the relay behind an offer to start its guest for one waiter, naming what the turn keeper
   * mounts for it; the guest's TLS connection follows.
   */
  function startGuest(socket: Socket, waiter: LaneWaiter, askedBy: GuestAsker) {
    const launch = newGuestLaunch(peerKey(socket), askedBy)
    launches.set(launch.peer, launch)
    // A later offer may reuse the peer address once this one closes; leave its launch alone.
    socket.once('close', () => {
      if (launches.get(launch.peer) === launch) {
        launches.delete(launch.peer)
      }
    })
    socket.removeAllListeners('data')
    socket.pause()
    socket.write(laneStart(waiter.selector))
    timingEvent('vm_guest_go', launchFields(launch))
    server.emit('connection', socket)
  }

  /**
   * Starts a guest for `waiter` when it has no idle or starting connection; each waiter's poll
   * calls this, and the offers start no more than one for it at a time.
   */
  function demand(waiter: LaneWaiter, askedBy: GuestAsker) {
    if (lifetime.signal.aborted) {
      return
    }
    const offer = offers.next(waiter)
    if (offer) {
      startGuest(offer, waiter, askedBy)
    }
  }

  /** The waiter has gone: a guest started for it and not yet used is closed, as no one else may. */
  function leaveLane(waiter: LaneWaiter) {
    offers.leave(waiter)
    for (const socket of idle.keys()) {
      if (lanes.get(socket)?.waiter === waiter) {
        socket.destroy()
      }
    }
  }

  const front = createTcpServer((socket) => {
    transports.add(socket)
    socket.once('close', () => transports.delete(socket))
    socket.on('error', () => socket.destroy())
    sniff(socket)
  })
  front.maxConnections = MAX_PEERS + MAX_LANE_OFFERS
  front.listen(port, '127.0.0.1')
  await once(front, 'listening')

  /** Whether an admitted turn connection serves `route`. */
  function servesRoute(socket: TLSSocket, route: GuestRoute) {
    return (
      providerRoutes.get(socket) === route.providerRoute && rich.has(socket) === route.toolWorker
    )
  }

  /**
   * The idle turn connection started for `waiter`, of the manifest's route; `probe` and `reap`
   * ask for those proofs.
   */
  function idlePeer(
    waiter: LaneWaiter,
    manifest: Record<string, unknown>,
    probe = false,
    reap = false,
  ) {
    const route = guestRoute(manifest)
    return [...idle].find(
      ([socket]) =>
        lanes.get(socket)?.waiter === waiter &&
        (!probe || probePeers.has(socket)) &&
        (!reap || reapPeers.has(socket)) &&
        servesRoute(socket, route),
    )
  }

  /** Whether the route has an open turn connection or lane offer: its relay is running. */
  function routeConnected(route: GuestRoute) {
    return (
      offers.hasOffer(routeKey(route)) ||
      [...admittedTurns].some((socket) => servesRoute(socket, route))
    )
  }

  function socketRouteKey(socket: TLSSocket) {
    return routeKey({ providerRoute: providerRoutes.get(socket), toolWorker: rich.has(socket) })
  }

  /** Whether an admitted turn connection of the route is open, so its turns are busy. */
  function busyConnection(route: GuestRoute) {
    return [...admittedTurns].some((socket) => servesRoute(socket, route))
  }

  /** Connections admitted and offers made for the route so far, which only ever grow. */
  function admissionsOf(route: GuestRoute) {
    return (routeAdmissions.get(routeKey(route)) ?? 0) + offers.offersMade(routeKey(route))
  }

  /**
   * An idle connection of the manifest's route for a probe, started with `go probe` on one of its
   * relay's offers when there is none: it mounts no credential, so it serves a command of any
   * version, after a sign-out or a deleted version too. `reap` asks for a tool supervisor's
   * removal receipt, which only a command that names no run still needs. `leave` ends the probe's
   * claim on a guest started for it.
   */
  function probeConnections(manifest: Record<string, unknown>, reap: boolean) {
    const route = guestRoute(manifest)
    const waiter = offers.wait(routeKey(route), 'probe')

    const available = () => {
      const peer = idlePeer(waiter, manifest, true, reap)
      if (!peer) {
        demand(waiter, { kind: 'probe' })
      }
      return peer
    }

    return { available, leave: () => leaveLane(waiter) }
  }

  /**
   * Whether the guest confirms the worker of an earlier turn removed, for the exact command that
   * turn sent (as recorded on its slot). Only `worker_removed` confirms; anything else, an
   * unreadable command, one of a profile no guest runs or no peer before `signal` ends, does not.
   */
  async function confirmReaped(commandText: string, signal: AbortSignal) {
    const command = reapCommand(commandText)
    if (!command) {
      return false
    }
    // A command that names its run is confirmed by the keeper's removal record, which any probe
    // guest of the route reads; an older one only by a tool supervisor's receipt.
    // TODO(#806): a plain command without a run ID can occupy multiple lanes waiting for a tool receipt.
    const probe = probeConnections(command.manifest, !namesRun(command))
    try {
      const proof = await probeTerminal(
        probe.available,
        idle,
        command,
        AbortSignal.any([signal, closing.signal]),
        true,
        faultPeers,
      )
      return proof?.terminalOutcome === 'worker_removed'
    } finally {
      probe.leave()
    }
  }

  /**
   * Waits for an idle connection of the turn's route until `deadline`, asking its relay for a
   * guest meanwhile. Throws the requeue or the absent-relay failure when none comes.
   */
  async function turnConnection(
    route: GuestRoute,
    manifest: Record<string, unknown>,
    selector: LaneSelector,
    deadline: number,
    signal: AbortSignal,
    sampleId: string,
  ) {
    const key = routeKey(route)
    const waiter = offers.wait(key, selector)
    const waiting = AbortSignal.any([signal, lifetime.signal])
    try {
      const admittedBefore = admissionsOf(route)
      const failedBefore = offers.failedStarts(key)
      // Guests of the route admitted so far, without the offers `admissionsOf` adds.
      const greetedBefore = routeAdmissions.get(key) ?? 0
      // A busy connection or an offer of the route at any point shows its relay is running.
      let relaySeen = routeConnected(route)
      for (;;) {
        // TODO(#1000): a peer taken here is used even when the deadline has just passed.
        const connection = idlePeer(waiter, manifest)
        if (connection) {
          idle.delete(connection[0])
          return connection
        }
        if (clock.now() >= deadline) {
          // So does one admitted or offered during the wait, even if it closed between samples.
          relaySeen ||= admissionsOf(route) !== admittedBefore
          // But a relay none of whose guests greeted during the whole wait, one failing or still
          // starting at its end, can't run turns now; this turn's leaving stops a starting one.
          const startsFailed = offers.failedStarts(key) !== failedBefore || offers.hasStarting(key)
          const unusable =
            startsFailed &&
            (routeAdmissions.get(key) ?? 0) === greetedBefore &&
            !busyConnection(route)
          throw noConnection(route, relaySeen && !unusable)
        }
        demand(waiter, { kind: 'turn', sampleId })
        await sleep(100, { signal: waiting }).catch((error: unknown) => {
          // Closed with nothing sent: the turn goes back to the queue, as a cancellation doesn't.
          if (!signal.aborted) {
            throw new SessionCapacityUnavailable()
          }
          throw error
        })
        relaySeen ||= routeConnected(route)
      }
    } finally {
      leaveLane(waiter)
    }
  }

  const driver: SessionDriver = async (turn, context) => {
    const route = guestRoute(context.manifest)
    const toolWorker = route.toolWorker
    if (toolWorker && !options) {
      throw new Error('protected_hosts_required')
    }
    const recordChild = context.recordChild
    if (!recordChild) {
      throw new Error('turn_child_recorder_required')
    }
    // One turn at a time starts on the VM, from its guest's start to its provider's admission.
    const started = await enterStartup(context.signal)
    try {
      const credentialVersion = options?.selectVersion
        ? await options.selectVersion(route.kind)
        : context.credentialVersion
      if (credentialVersion === null) {
        throw new NativeSessionError('agent_login_required')
      }
      return await runTurn(turn, { ...context, credentialVersion, recordChild }, route, started)
    } finally {
      started()
    }
  }

  /**
   * The turn's place at the startup gate. A turn still waiting when the bridge closes, or that
   * waits past the bound, sent nothing and goes back to the queue; a cancelled one rejects.
   */
  async function enterStartup(signal: AbortSignal) {
    const waiting = AbortSignal.any([signal, lifetime.signal])
    const started = await startupGate
      .enter(waiting, turnTiming.startupWaitMs)
      .catch((error: unknown) => {
        if (signal.aborted) {
          throw error
        }
        return undefined
      })
    if (!started) {
      throw new SessionCapacityUnavailable()
    }
    return started
  }

  /** One turn on a connection of its route; `admitted` ends its hold on the startup gate. */
  async function runTurn(
    turn: SessionTurn,
    context: SessionDriverContext & {
      recordChild: NonNullable<SessionDriverContext['recordChild']>
    },
    route: GuestRoute,
    admitted: () => void,
  ) {
    const toolWorker = route.toolWorker
    const waitMs = toolWorker ? turnTiming.toolWorkerPeerWaitMs : turnTiming.peerWaitMs
    const deadline = clock.now() + waitMs
    const sampleId = newSampleId()
    const idleAtStart = new Set(idle.keys())
    timingEvent('vm_turn_acquiring', { sample_id: sampleId, route: routeKey(route) })
    const [socket, frames] = await turnConnection(
      route,
      context.manifest,
      turnSelector(context),
      deadline,
      context.signal,
      sampleId,
    )
    const lane = lanes.get(socket)!.binding
    if (lane.credential_missing) {
      // The keeper couldn't mount the version this turn's lane was started for: nothing is sent,
      // and the attempt waits for login and reads the version in use again when it retries.
      socket.destroy()
      throw new NativeSessionError('agent_login_required')
    }
    let providerAdmitted = false

    // The provider's first validated frame admits the turn; later frames and releases log nothing.
    const admitProvider = () => {
      if (!providerAdmitted) {
        providerAdmitted = true
        const launch = turnLaunch.get(socket)
        timingEvent('vm_turn_admitted', {
          sample_id: sampleId,
          route: routeKey(route),
          peer: peerKey(socket),
          was_idle: idleAtStart.has(socket),
          started_by: startedBy(launch, sampleId),
          ...(launch ? { launch_id: launch.launchId } : {}),
        })
      }
      admitted()
    }

    const stop = () => socket.destroy()

    context.signal.addEventListener('abort', stop, { once: true })
    const deliveredItems = new Set<string>()
    const releases = new TurnEvidenceReleases()
    // A `/7` release recording in the background, which the turn's next tool request waits for.
    let releaseCommit: Promise<void> | undefined
    const command = {
      protocol,
      ...context.identity,
      manifest: context.manifest,
      resume: turn.resume,
      instructions: turn.instructions,
      text: turn.text,
      tools: turn.tools,
      ...(toolWorker ? { protected_hosts: options!.protectedHosts, evidenceRelease: 1 } : {}),
      // What the guest greeted with: it refuses the command unless this is its own mount, and a
      // probe resends the recorded command unchanged, so the journal's digest never moves.
      credential: turnCredential(lane),
    }
    let dispatched = false
    // The guest was told its inbox read failed, so it ends the turn as a failed delivery.
    let inboxReadFailed = false
    // Asked for only from a guest that offers it, for a turn whose runner keeps a record.
    const rawOutput = context.rawOutput
    const selection = context.manifest.agent
    const trailer = rawOutput && selection && trailerPeers.has(socket) ? rawOutput : undefined
    // Set once the trailer reader owns the connection; nothing here closes it after that.
    let handedOff = false

    /** The turn's next item; a failed read is a reply, for a guest that takes one. */
    const nextItem = async () => {
      try {
        return await turn.nextDelivery()
      } catch (error) {
        if (!faultPeers.has(socket) || context.signal.aborted) {
          throw error
        }
        inboxReadFailed = true
        log.warn({
          event: 'vm_inbox_read_failed',
          attempt_id: context.identity.attemptId,
          error,
        })
        return 'read_failed' as const
      }
    }

    /** A turn end's error; the delivery failure this side reported settles as a host's does. */
    const endError = (end: TurnEnd) =>
      (inboxReadFailed && deliveryFailure(end)) || turnEndError(end)

    const handOff = () => {
      if (!trailer || !selection) {
        return
      }
      context.signal.removeEventListener('abort', stop)
      handedOff = true
      trailer.collect(
        trailerSource(
          selection.provider,
          () =>
            awaitTrailer({
              frames,
              socket,
              route: selection,
              hop: 'final',
              cutoff: trailer.cutoff,
              signal: trailer.discarded,
            }),
          socket,
          trailer.discarded,
          trailer.cutoff,
        ),
      )
    }

    try {
      context.signal.throwIfAborted()
      // Committed before the guest can start anything, so a restart can ask about this command;
      // the keeper's removal record of its run answers even if the guest never read it.
      const mounted = lane.version_id ? { ...route.kind, version_id: lane.version_id } : undefined
      await context.recordChild({ kind: 'vm', command: JSON.stringify(command) }, mounted)
      // A cancellation during the write already closed the connection: nothing was sent.
      context.signal.throwIfAborted()
      if (socket.destroyed) {
        throw new NativeSessionError('agent_vm_unavailable')
      }

      const send = async () => {
        // Stopped while the gate decided: the connection is closed and nothing went out.
        context.signal.throwIfAborted()
        if (socket.destroyed) {
          throw new NativeSessionError('agent_vm_unavailable')
        }
        dispatched = true
        // The cutoff goes beside the recorded command, as the time left when it is sent. Each
        // field goes only to a guest that offered it: any other would hash it with the command.
        await frames.send({
          ...command,
          ...(trailer ? { [RAW_OUTPUT_FIELD]: { cutoff_ms: remainingMs(trailer.cutoff) } } : {}),
          ...(faultPeers.has(socket) ? { [TURN_FAULTS_FIELD]: TURN_FAULTS_VERSION } : {}),
        })
      }

      await (context.sendGate ? context.sendGate(send) : send())
      for (;;) {
        const msg = await frames.read()
        context.signal.throwIfAborted()
        const end = readFinalFrame(msg, context.manifest.agent?.provider, reportDrop)
        if (end && end.outcome !== 'done') {
          dispatched = false
          handOff()
          throw endError(end)
        }
        const refused = readRefusal(msg)
        if (refused) {
          throw refused
        }
        if (
          msg.provider &&
          typeof msg.provider === 'object' &&
          'providerSessionId' in msg.provider &&
          'actualModel' in msg.provider
        ) {
          const { providerSessionId, actualModel } = msg.provider
          if (
            typeof providerSessionId !== 'string' ||
            providerSessionId.length > 256 ||
            typeof actualModel !== 'string' ||
            actualModel.length > 256
          ) {
            throw new Error('invalid_provider_identity')
          }
          admitProvider()
          await turn.onStarted({ providerSessionId, actualModel })
          await frames.send({ ok: true })
          continue
        }
        if ('sentEffort' in msg) {
          // The guest may report only the effort this turn's input sealed.
          const sealed = context.manifest.agent?.effort
          if (sealed === undefined || msg.sentEffort !== sealed) {
            throw new Error('invalid_sent_effort')
          }
          admitProvider()
          await turn.onEffortSent(sealed)
          await frames.send({ ok: true })
          continue
        }
        if ('releaseId' in msg) {
          if (!toolWorker) {
            throw new Error('unexpected_evidence_release')
          }
          releases.confirm(msg.releaseId, (release) => {
            requireReleasedView(release)
            if (!context.releaseView) {
              throw new Error('unexpected_evidence_release')
            }
            // Not awaited, so the frame loop goes on; a failed commit leaves the view uncitable.
            releaseCommit = context.releaseView(release.viewSeq).catch((error: unknown) => {
              log.warn({
                event: 'vm_view_release_failed',
                attempt_id: context.identity.attemptId,
                error,
              })
            })
          })
          await frames.send({ ok: true })
          continue
        }
        if (msg.nextDelivery === true) {
          const item = await nextItem()
          if (item === 'read_failed') {
            await frames.send(INBOX_READ_FAILED)
            continue
          }
          if (item) {
            deliveredItems.add(item.seq.toString())
          }
          await frames.send(item ? { text: item.text, seq: item.seq.toString() } : {})
          continue
        }
        if (msg.progress === true) {
          // Every item the provider accepted; an older guest reports only its last.
          const reported =
            typeof msg.delivered === 'string'
              ? [msg.delivered]
              : Array.isArray(msg.delivered)
                ? msg.delivered
                : []
          for (const seq of reported) {
            if (typeof seq === 'string' && deliveredItems.has(seq)) {
              turn.onDelivered(BigInt(seq))
            }
          }
          if (typeof msg.version === 'string' && /^[0-9.]{1,32}$/.test(msg.version)) {
            turn.onCliVersion?.(msg.version)
          }
          await frames.send({ ok: true })
          continue
        }
        if (typeof msg.mcp === 'string') {
          if (releaseCommit) {
            // So a citation right after a fetch finds the view released, unless the commit is slow.
            const held = releaseCommit
            releaseCommit = undefined
            await holdForReleases(held, options?.releaseHoldMs)
          }
          const response = await fetch(turn.toolUrl, {
            method: 'POST',
            redirect: 'error',
            signal: context.signal,
            headers: {
              Authorization: 'Bearer ' + turn.capability,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body: msg.mcp,
          })
          const maxBytes =
            toolWorker && evidenceRequest(msg.mcp) ? evidenceReplyMaxBytes : undefined
          const body = response.body
            ? await readBounded(response.body as unknown as AsyncIterable<Uint8Array>, maxBytes)
            : ''
          // Only a fetched image can become citable; a preview's or an image tool's images get no release.
          const evidence = evidenceRequest(msg.mcp)
          const fetchRequest = evidence?.kind === 'fetch' ? evidence : undefined
          const envelope =
            toolWorker && response.status === 200 && fetchRequest
              ? releases.prepare(fetchRequest.id, body, response.headers.get(evidenceFormatHeader))
              : {}
          await frames.send({ status: response.status, body, ...envelope }, maxBytes)
          continue
        }
        if (end?.outcome === 'done') {
          handOff()
          return
        }
        // A whole frame, but none this turn takes.
        throw new RunnerFrameError('invalid_runner_frame')
      }
    } catch (error) {
      if (dispatched) {
        socket.destroy()
        const cancelled = context.signal.aborted
        // A cancellation closed the connection itself, so what the read then saw explains nothing.
        const interruption = cancelled ? undefined : turnInterruption(error)
        if (cancelled) {
          // Cancellation has already closed the original connection. Wait only for the keeper's
          // removal record of the command's run, independently bounded from the cancelled
          // operation.
          admitted()
          const probe = probeConnections(context.manifest, false)
          const proofTimeout = timeoutSignal(45_000, { signal: closing.signal })
          const proof = await probeTerminal(
            probe.available,
            idle,
            command,
            proofTimeout.signal,
            true,
            faultPeers,
          ).finally(() => {
            proofTimeout.cancel()
            probe.leave()
          })
          if (proof?.terminalOutcome === 'worker_removed') {
            throw new NativeSessionError('agent_process_failed')
          }
        } else if (probePeers.has(socket)) {
          // The probe guest reads the exact turn journal, after the run's removal record: a
          // terminal journal settles as recorded; with none, a removal record settles the turn as
          // interrupted with its worker gone. Neither leaves the original interruption path in
          // control.
          admitted()
          const probe = probeConnections(context.manifest, false)
          const probeTimeout = timeoutSignal(turnTiming.journalProbeMs ?? JOURNAL_PROBE_MS, {
            signal: AbortSignal.any([context.signal, closing.signal]),
          })
          const answer = await probeTerminal(
            probe.available,
            idle,
            command,
            probeTimeout.signal,
            false,
            faultPeers,
          ).finally(() => {
            probeTimeout.cancel()
            probe.leave()
          })

          // The probe settles the turn, so only the log keeps what cut it short. An unsettled one
          // is logged once by the runner, with this error as its cause.
          const noteInterrupted = () =>
            log.warn({
              event: 'vm_turn_interrupted',
              attempt_id: context.identity.attemptId,
              error,
            })

          if (answer?.terminalOutcome === 'worker_removed') {
            noteInterrupted()
            throw new NativeSessionError('agent_process_failed', {
              cause: stoppedTurnInterruption(error),
            })
          }
          const end = answer && readProbeAnswer(answer, reportDrop)
          if (end) {
            noteInterrupted()
          }
          if (end?.outcome === 'done') {
            return
          }
          if (end) {
            throw endError(end)
          }
        }
        throw new ResearchReapPendingError({ cause: error, interruption })
      }
      throw error
    } finally {
      context.signal.removeEventListener('abort', stop)
      if (!handedOff) {
        socket.destroy()
      }
    }
  }

  return {
    driver,
    confirmReaped,
    /** Ends every wait for a removal proof, leaving connections open; `close` does this too. */
    endProofWaits() {
      closing.abort()
    },
    // Bound, so each stays callable on its own.
    providerStatus: statusService.providerStatus.bind(statusService),
    modelCatalog: catalogService.modelCatalog.bind(catalogService),
    credentialCommand: commandService.credentialCommand.bind(commandService),
    /** How many VM turns the agent VM holds, from the latest guest's memory report. */
    turnCapacity() {
      return vmTurnCapacity(vmMemory)
    },
    close() {
      lifetime.abort()
      closing.abort()
      for (const socket of transports) {
        socket.destroy()
      }
      front.close()
    },
  }
}

/** Whether a recorded command names its keeper run, so its removal record can settle it. */
function namesRun(command: Record<string, unknown>) {
  return commandCredential(command.credential) !== undefined
}

/**
 * The start line's selector for a turn: the version the worker read as in use, or the guest
 * default until the worker names one.
 */
function turnSelector(context: SessionDriverContext): LaneSelector {
  const version = context.credentialVersion
  if (version === undefined) {
    return 'default'
  }
  if (!isVersionId(version)) {
    throw new Error('invalid_credential_version')
  }
  return version
}

/**
 * Why a turn got no connection: its route's connections were all busy, so it waits in the queue,
 * or none was open, so its relay isn't running. A subscription route without tools needs a sign-in
 * for its relay to run; any other route has no VM connection.
 */
function noConnection(route: GuestRoute, relaySeen: boolean) {
  if (relaySeen) {
    return new SessionCapacityUnavailable()
  }
  if ((route.providerRoute === 'claude' || route.providerRoute === 'codex') && !route.toolWorker) {
    return new NativeSessionError('agent_login_required')
  }
  return new NativeSessionError('agent_vm_unavailable')
}

async function probeTerminal(
  available: (probe: boolean) => [TLSSocket, Frames] | undefined,
  idle: Map<TLSSocket, Frames>,
  command: Record<string, unknown>,
  deadline: AbortSignal,
  requireReap: boolean,
  faultPeers: WeakSet<TLSSocket>,
) {
  let claimed: TLSSocket | undefined
  // Logged when it changes: each guest asked may refuse alike until the budget ends.
  let lastRefusal: string | undefined

  const stop = () => claimed?.destroy()

  try {
    while (!deadline.aborted) {
      const candidate = available(true)
      if (!candidate) {
        await sleep(100, { signal: deadline })
        continue
      }
      const [socket, frames] = candidate
      claimed = socket
      idle.delete(socket)
      deadline.addEventListener('abort', stop, { once: true })
      try {
        await frames.send({
          inspectTerminal: command,
          ...(requireReap ? { requireReap: true } : {}),
          ...(faultPeers.has(socket) ? { [TURN_FAULTS_FIELD]: TURN_FAULTS_VERSION } : {}),
        })
        const answer = await frames.read()
        const refused = readRefusal(answer)
        if (refused) {
          if (refused.refusal !== lastRefusal) {
            lastRefusal = refused.refusal
            log.info({
              event: 'vm_probe_refused',
              attempt_id: String(command.attemptId),
              refusal: refused.refusal,
            })
          }
          // No answer, as a guest that only closes: the next relay is asked.
          throw refused
        }
        // A removal receipt can land after one relay has already given up. Ask the next one
        // until the budget ends; any other probe still takes the first answer it gets.
        if (!requireReap || answer.terminalOutcome === 'worker_removed') {
          return answer
        }
      } catch {
        // A dropped relay, or a guest that has not seen the receipt yet.
      }
      deadline.removeEventListener('abort', stop)
      socket.destroy()
      claimed = undefined
      // A lost probe reply cannot decide the outcome. Ask again with the same recorded
      // command, without extending the original deadline or starting a provider.
      await sleep(PROBE_RETRY_PAUSE_MS, { signal: deadline })
    }
  } catch {
    // Waiting for the next relay ended with the deadline. No outcome was confirmed.
  } finally {
    deadline.removeEventListener('abort', stop)
    claimed?.destroy()
  }
}
