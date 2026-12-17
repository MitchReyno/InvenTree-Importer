import type { DefaultFact } from './credentials/credential-versions.ts'
import { clock, sleep, timeoutSignal } from '#/time/clock.ts'
import { evidenceFormatHeader, TurnEvidenceReleases } from './evidence/evidence-release.ts'
import { evidenceRequest } from './evidence/evidence-request.ts'
import { vmAgentProfile, vmToolProfile } from '#/processing/sessions/session-policy.ts'
import { checkServerIdentity, createServer, type TLSSocket } from 'node:tls'
import { createServer as createTcpServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type {
  SessionDriver,
  SessionDriverContext,
} from '#/agents/session/session-runner.service.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { coordinatorEvidenceReplyLimit, Frames, protocol, readBounded } from './frames.ts'
import { SessionCapacityUnavailable, type SessionTurn } from '#/agents/session/session-adapters.ts'
import { MAX_SESSION_SLOTS } from '#/agents/session/slots.service.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { dropReporter, readFinalFrame, readProbeAnswer, turnEndError } from './turns/turn-end.ts'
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
import {
  guestProviderStatus,
  LEGACY_STATUS_PROTOCOL,
  MIN_STATUS_WITHIN_MS,
  STATUS_FRAME_LIMIT,
  STATUS_PROTOCOL,
  type GuestProviderStatus,
  type StatusProvider,
} from './provider-status.ts'
import {
  COMMAND_FRAME_LIMIT,
  COMMAND_PROTOCOL,
  commandAnswer,
  LEGACY_COMMAND_PROTOCOLS,
  type CredentialCommand,
  type GuestCommandAnswer,
} from './credentials/credential-command.ts'
import {
  CATALOG_FRAME_BYTES,
  CATALOG_PROTOCOL,
  CATALOG_READ_MS,
  guestCatalogAnswer,
  LEGACY_CATALOG_PROTOCOL,
  type GuestCatalogAnswer,
} from './model-catalog.ts'

export interface SessionBridgeOptions {
  commandAvailable?: () => void
  /** Allocate the observation order at send time, before replies can cross. */
  beginObservation?: (
    provider: StatusProvider,
    method: 'subscription' | 'api_key',
  ) => (fact: DefaultFact) => Promise<void>
  /** Resolve after waiting for startup. Null means the user removed this credential. */
  selectVersion?: (kind: {
    provider: 'claude' | 'codex'
    authentication: 'api_key' | 'subscription'
  }) => Promise<string | null | undefined>
  /** Grants a confirmed release: the version to the job, and its page to the attempt that saw it. */
  confirmEvidence?: (
    job: string,
    version: string,
    delivered?: { attemptId: string; page: number },
  ) => void
  /** `INTAKE_VM_EVIDENCE_IMAGE`; `original` lifts the evidence reply limit. */
  evidenceImage?: 'original' | 'preview'
  /** Hosts each tool turn's egress proxy refuses; see `bridgeProtectedHosts`. */
  protectedHosts: readonly string[]
  /** How long a turn's next tool request waits for a `/7` photo release to commit. */
  releaseHoldMs?: number
}

/** How long a provider status read may take, and how much of that may go to finding its peer. */
export interface StatusTiming {
  deadlineMs: number
  peerWaitMs: number
}

/** How long a catalogue read may take, and the wait for a peer. */
export interface CatalogTiming {
  readMs: number
  peerWaitMs: number
}

const CATALOG_TIMING: CatalogTiming = {
  readMs: CATALOG_READ_MS,
  peerWaitMs: 500,
}

/** The paired services whose support is decided by their own connection's greeting. */
type GuestService = 'status' | 'catalog' | 'command'

/** The protocol each service's outdated guest greets with. */
const LEGACY_SERVICE_PROTOCOLS = new Map<unknown, GuestService>([
  [LEGACY_STATUS_PROTOCOL, 'status'],
  [LEGACY_CATALOG_PROTOCOL, 'catalog'],
  ...LEGACY_COMMAND_PROTOCOLS.map((protocol) => [protocol, 'command'] as const),
])

/** What a catalogue request got: the guest's answer, or why there was none. */
export type BridgeCatalogAnswer = GuestCatalogAnswer

/**
 * Turn connections the bridge holds. Busy ones never outnumber the slots, and each relay adds one
 * ready connection; this leaves room for every relay of a deployment beside the slots' turns.
 */
const MAX_TURN_PEERS = 2 * MAX_SESSION_SLOTS
/** Status connections per provider, apart from turns: its relay's, with room for a reconnect. */
const MAX_STATUS_PEERS_PER_PROVIDER = 2
const MAX_STATUS_PEERS = 2 * MAX_STATUS_PEERS_PER_PROVIDER
/** Catalogue connections per provider, apart from turns and status, on the same terms. */
const MAX_CATALOG_PEERS_PER_PROVIDER = 2
const MAX_CATALOG_PEERS = 2 * MAX_CATALOG_PEERS_PER_PROVIDER
/** Credential command connections per provider, apart from the rest, on the same terms. */
const MAX_COMMAND_PEERS_PER_PROVIDER = 2
const MAX_COMMAND_PEERS = 2 * MAX_COMMAND_PEERS_PER_PROVIDER
/** How long a credential command waits for its relay's connection when none is idle. */
const COMMAND_PEER_WAIT_MS = 500
/** Every connection the bridge admits apart from lane offers. */
const MAX_PEERS = MAX_TURN_PEERS + MAX_STATUS_PEERS + MAX_CATALOG_PEERS + MAX_COMMAND_PEERS

/** Why a credential command got no guest answer, or the guest's own answer. */
export type BridgeCommandAnswer =
  | GuestCommandAnswer
  | {
      provider: StatusProvider
      // `timeout` and `lost` come after the command was sent, so the guest may have acted.
      outcome: 'vm_unreachable' | 'guest_outdated' | 'service_unavailable' | 'timeout' | 'lost'
    }

/** Time a guest's answer needs to arrive once its read has ended. */
const GUEST_ANSWER_MARGIN_MS = 100
/**
 * Bounds the wait for a released photo view's commit before the turn's next tool request goes
 * on; a citation of a view still uncommitted is refused as unreleased, and it can fetch again.
 */
const RELEASE_HOLD_MS = 5_000

/** Under the API's 2 s request, leaving it time to answer. */
const STATUS_TIMING: StatusTiming = { deadlineMs: 1800, peerWaitMs: 500 }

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

export type BridgeStatusUnknownReason =
  | 'not_configured'
  | 'vm_unreachable'
  | 'service_unavailable'
  | 'guest_outdated'
  | 'busy'
  | 'timeout'
  | 'checking'

type UnknownStatus = { state: 'unknown'; reason: BridgeStatusUnknownReason }

/**
 * Each provider's status as the coordinator read it; unknown is never signed out. `checked_at`
 * is when the guest established a known state, on this server's clock.
 */
export type ClaudeBridgeStatus =
  | {
      state: 'saved'
      version_id?: string | null
      revision: string
      saved_at: string | null
      checked_at: string
    }
  | { state: 'not_saved'; version_id?: string | null; revision: string; checked_at: string }
  | UnknownStatus
export type CodexBridgeStatus =
  | {
      state: 'signed_in' | 'signed_out' | 'signing_in'
      version_id?: string | null
      checked_at: string
      refreshing: boolean
    }
  | UnknownStatus

export interface BridgeProviderStatuses {
  hostKeys?: Record<StatusProvider, boolean>
  claude: ClaudeBridgeStatus
  codex: CodexBridgeStatus
}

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
  // Turn connections that reached the idle pool and are still open, idle or busy.
  const admittedTurns = new Set<TLSSocket>()
  // Turn connections ever admitted per route, so a waiter sees one that came and went unsampled.
  const routeAdmissions = new Map<string, number>()
  const rich = new WeakSet<TLSSocket>()
  const reapPeers = new WeakSet<TLSSocket>()
  const probePeers = new WeakSet<TLSSocket>()
  const providerRoutes = new WeakMap<TLSSocket, string>()
  const connected = new Set<TLSSocket>()
  const turnSockets = new Set<TLSSocket>()
  const statusSockets = new Set<TLSSocket>()
  const statusProvider = new WeakMap<TLSSocket, StatusProvider>()
  const statusPeers = { claude: new Map<TLSSocket, Frames>(), codex: new Map<TLSSocket, Frames>() }
  const catalogSockets = new Set<TLSSocket>()
  const catalogPeers = { claude: new Map<TLSSocket, Frames>(), codex: new Map<TLSSocket, Frames>() }
  const commandSockets = new Set<TLSSocket>()
  const commandPeers = { claude: new Map<TLSSocket, Frames>(), codex: new Map<TLSSocket, Frames>() }
  // Each service's providers whose latest connection greeted with that service's version 1
  // protocol; a current connection for the same service and provider clears the mark.
  const outdated: Record<GuestService, Set<StatusProvider>> = {
    status: new Set(),
    catalog: new Set(),
    command: new Set(),
  }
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
  const server = createServer(
    { ...(await pairing(directory)), requestCert: true },
    settled(
      async (socket: TLSSocket) => {
        if (
          !socket.authorized ||
          checkServerIdentity('bench-guest', socket.getPeerCertificate()) ||
          connected.size >= MAX_PEERS
        ) {
          socket.destroy()
          return
        }
        connected.add(socket)
        socket.once('close', () => {
          connected.delete(socket)
          turnSockets.delete(socket)
          admittedTurns.delete(socket)
          statusSockets.delete(socket)
          idle.delete(socket)
          statusPeers.claude.delete(socket)
          statusPeers.codex.delete(socket)
          catalogSockets.delete(socket)
          catalogPeers.claude.delete(socket)
          catalogPeers.codex.delete(socket)
          commandSockets.delete(socket)
          commandPeers.claude.delete(socket)
          commandPeers.codex.delete(socket)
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
          const legacyService = LEGACY_SERVICE_PROTOCOLS.get(greeting.ready)
          if (legacyService) {
            refuseOutdatedPeer(legacyService, greeting)
          }
          if (greeting.ready === STATUS_PROTOCOL) {
            admitStatusPeer(socket, frames, greeting)
            return
          }
          if (greeting.ready === CATALOG_PROTOCOL) {
            admitCatalogPeer(socket, frames, greeting)
            return
          }
          if (greeting.ready === COMMAND_PROTOCOL) {
            admitCommandPeer(socket, frames, greeting)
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

  /** A service greeting's provider: exactly `ready` and a known provider, or refused. */
  function serviceProvider(greeting: Record<string, unknown>): StatusProvider {
    const provider = greeting.provider
    if ((provider !== 'claude' && provider !== 'codex') || Object.keys(greeting).length !== 2) {
      throw new Error('runner_protocol_mismatch')
    }
    return provider
  }

  /** A version 1 service connection marks its provider's service outdated and is refused. */
  function refuseOutdatedPeer(service: GuestService, greeting: Record<string, unknown>): never {
    outdated[service].add(serviceProvider(greeting))
    throw new Error('runner_service_outdated')
  }

  /** A status connection carries reads only; it never enters the turn pool. */
  function admitStatusPeer(socket: TLSSocket, frames: Frames, greeting: Record<string, unknown>) {
    const provider = serviceProvider(greeting)
    // Per provider, so one provider's relays never crowd out the other's status.
    const admitted = [...statusSockets].filter((other) => statusProvider.get(other) === provider)
    if (admitted.length >= MAX_STATUS_PEERS_PER_PROVIDER) {
      throw new Error('runner_capacity')
    }
    statusSockets.add(socket)
    statusProvider.set(socket, provider)
    socket.setTimeout(0)
    statusPeers[provider].set(socket, frames)
    outdated.status.delete(provider)
  }

  /** A catalogue connection carries reads only, under its own allowance per provider. */
  function admitCatalogPeer(socket: TLSSocket, frames: Frames, greeting: Record<string, unknown>) {
    const provider = serviceProvider(greeting)
    if (catalogPeers[provider].size + catalogBorrowed[provider] >= MAX_CATALOG_PEERS_PER_PROVIDER) {
      throw new Error('runner_capacity')
    }
    catalogSockets.add(socket)
    socket.setTimeout(0)
    catalogPeers[provider].set(socket, frames)
    outdated.catalog.delete(provider)
  }

  /** A command connection carries credential commands only, under its own allowance. */
  function admitCommandPeer(socket: TLSSocket, frames: Frames, greeting: Record<string, unknown>) {
    const provider = serviceProvider(greeting)
    const admitted = commandPeers[provider].size + (commandBorrowed[provider] ? 1 : 0)
    if (admitted >= MAX_COMMAND_PEERS_PER_PROVIDER) {
      throw new Error('runner_capacity')
    }
    commandSockets.add(socket)
    socket.setTimeout(0)
    commandPeers[provider].set(socket, frames)
    outdated.command.delete(provider)
    options?.commandAvailable?.()
  }

  /** Only an admitted peer proves reachability. Relay offers precede pairing. */
  function vmReachable() {
    return connected.size > 0
  }

  // Whether a credential command is running for each provider; a second is refused as busy.
  const commandBorrowed = { claude: false, codex: false }

  // An outdated service's connection is refused as soon as it greets, so with nothing else
  // connected the VM would look unreachable: the outdated mark is checked first. It stands until
  // a current connection of that service and provider is admitted.
  // TODO(#476): an image with no command service reads `service_unavailable`, not `guest_outdated`.
  function absentCommand(provider: StatusProvider): BridgeCommandAnswer {
    if (outdated.command.has(provider)) {
      return { provider, outcome: 'guest_outdated' }
    }
    if (!vmReachable()) {
      return { provider, outcome: 'vm_unreachable' }
    }
    return { provider, outcome: 'service_unavailable' }
  }

  /** An idle command connection, waited for briefly when there is none. */
  async function commandPeer(provider: StatusProvider, signal: AbortSignal, deadlineAt: number) {
    const waitUntil = Math.min(clock.now() + COMMAND_PEER_WAIT_MS, deadlineAt)
    for (;;) {
      if (clock.now() >= deadlineAt || signal.aborted) {
        return undefined
      }
      const peer = commandPeers[provider].entries().next()
      if (!peer.done) {
        commandPeers[provider].delete(peer.value[0])
        return peer.value
      }
      if (clock.now() >= waitUntil) {
        return undefined
      }
      await sleep(Math.min(25, Math.ceil(waitUntil - clock.now())), { signal }).catch(() => {})
    }
  }

  /**
   * Sends one credential command to the provider's guest and waits at most `budgetMs` (or until
   * `workDeadline` when the channel supplies its monotonic deadline) for its answer. One runs at a
   * time per provider; another is refused as busy and is not queued. A command that expires before
   * starting its socket write returns `service_unavailable`; once delivery is attempted, expiry or
   * disconnect closes its connection and reports `timeout`/`lost` so the outcome stays unknown.
   */
  async function credentialCommand(
    command: CredentialCommand,
    budgetMs: number,
    cancel?: AbortSignal,
    workDeadline?: number,
  ): Promise<BridgeCommandAnswer> {
    const provider = command.provider
    if (commandBorrowed[provider]) {
      return { provider, outcome: 'busy' }
    }
    const deadlineAt = workDeadline ?? clock.now() + Math.max(0, budgetMs)
    if (closing.signal.aborted || cancel?.aborted) {
      return { provider, outcome: 'timeout' }
    }
    if (clock.now() >= deadlineAt) {
      return { provider, outcome: 'service_unavailable' }
    }
    commandBorrowed[provider] = true
    const timerExpired = new AbortController()
    const cancelDeadline = armDeadline(deadlineAt, () => timerExpired.abort(), true)
    const deadline = AbortSignal.any([
      timerExpired.signal,
      closing.signal,
      ...(cancel ? [cancel] : []),
    ])
    try {
      const peer = await commandPeer(provider, deadline, deadlineAt)
      if (!peer) {
        if (closing.signal.aborted || cancel?.aborted) {
          return { provider, outcome: 'timeout' }
        }
        if (clock.now() >= deadlineAt || timerExpired.signal.aborted) {
          return { provider, outcome: 'service_unavailable' }
        }
        return absentCommand(provider)
      }
      return await exchangeCommand(
        provider,
        peer,
        command,
        deadline,
        timerExpired.signal,
        deadlineAt,
      )
    } finally {
      cancelDeadline()
      commandBorrowed[provider] = false
    }
  }

  async function exchangeCommand(
    provider: StatusProvider,
    [socket, frames]: [TLSSocket, Frames],
    command: CredentialCommand,
    deadline: AbortSignal,
    timerExpired: AbortSignal,
    deadlineAt: number,
  ): Promise<BridgeCommandAnswer> {
    if (clock.now() >= deadlineAt || timerExpired.aborted) {
      commandPeers[provider].set(socket, frames)
      return { provider, outcome: 'service_unavailable' }
    }
    if (deadline.aborted) {
      commandPeers[provider].set(socket, frames)
      return { provider, outcome: 'timeout' }
    }

    // A late answer is dropped with its connection.
    const abandon = () => socket.destroy()

    deadline.addEventListener('abort', abandon, { once: true })
    let attempted = false
    try {
      const observe = options?.beginObservation?.(
        provider,
        'kind' in command && command.kind === 'key' ? 'api_key' : 'subscription',
      )
      if (clock.now() >= deadlineAt || timerExpired.aborted) {
        commandPeers[provider].set(socket, frames)
        return { provider, outcome: 'service_unavailable' }
      }
      if (deadline.aborted) {
        commandPeers[provider].set(socket, frames)
        return { provider, outcome: 'timeout' }
      }
      // Mark attempted delivery before starting the socket write so pending-write expiry or
      // disconnect reports `timeout`/`lost` rather than a proven zero-write `service_unavailable`.
      attempted = true
      await frames.send({ credential_command: command }, COMMAND_FRAME_LIMIT)
      const frame = await frames.read(COMMAND_FRAME_LIMIT)
      if (deadline.aborted || clock.now() >= deadlineAt) {
        throw new Error('command_timeout')
      }
      if (!('credential_answer' in frame) || Object.keys(frame).length !== 1) {
        throw new Error('invalid_credential_answer')
      }
      const answer = commandAnswer(command, frame.credential_answer)
      if ('default' in answer) {
        // TODO(#999): this database wait is not bounded by the command deadline.
        await observe?.(answer.default)
        if (deadline.aborted || clock.now() >= deadlineAt) {
          throw new Error('command_timeout')
        }
      }
      commandPeers[provider].set(socket, frames)
      return answer
    } catch {
      socket.destroy()
      if (deadline.aborted || clock.now() >= deadlineAt) {
        return { provider, outcome: attempted ? 'timeout' : 'service_unavailable' }
      }
      // Once attempted, the guest may have committed the command before its answer was lost.
      return { provider, outcome: attempted ? 'lost' : 'service_unavailable' }
    } finally {
      deadline.removeEventListener('abort', abandon)
    }
  }

  // Catalogue connections a request has taken and not yet returned or destroyed, per provider.
  const catalogBorrowed = { claude: 0, codex: 0 }

  /** As `absentCommand`: a service known to be outdated reads so before an unreachable VM. */
  function absentCatalog(provider: StatusProvider): BridgeCatalogAnswer {
    if (outdated.catalog.has(provider)) {
      return { kind: 'failure', failure: 'guest_outdated' }
    }
    if (connected.size === 0) {
      return { kind: 'failure', failure: 'vm_unreachable' }
    }
    return { kind: 'failure', failure: 'unavailable' }
  }

  /** An idle catalogue connection, waited for as `statusPeer` waits for a status one. */
  async function catalogPeer(provider: StatusProvider, signal: AbortSignal, endsAt: number) {
    const shortWaitUntil = clock.now() + catalogTiming.peerWaitMs
    for (;;) {
      if (clock.now() >= endsAt || signal.aborted) {
        return undefined
      }
      const peer = catalogPeers[provider].entries().next()
      if (!peer.done) {
        catalogPeers[provider].delete(peer.value[0])
        catalogBorrowed[provider]++
        return peer.value
      }
      const until = Math.min(
        endsAt,
        catalogBorrowed[provider] > 0 ? endsAt - GUEST_ANSWER_MARGIN_MS : shortWaitUntil,
      )
      if (clock.now() >= until) {
        return undefined
      }
      await sleep(Math.min(25, Math.ceil(until - clock.now())), { signal }).catch(() => {})
    }
  }

  /**
   * Asks the guest for a provider's model list, read with one concrete version. A
   * read that runs out closes its connection, which stops the guest's reader; the guest answers
   * `timeout` itself once it has reaped one.
   */
  async function modelCatalog(
    provider: StatusProvider,
    versionId: string,
    signal?: AbortSignal,
    method: 'subscription' | 'api_key' = 'subscription',
  ): Promise<BridgeCatalogAnswer> {
    const budgetMs = catalogTiming.readMs
    const endsAt = clock.now() + budgetMs
    const timerExpired = new AbortController()
    const cancelDeadline = armDeadline(endsAt, () => timerExpired.abort(), true)
    const stopped = AbortSignal.any([
      timerExpired.signal,
      closing.signal,
      ...(signal ? [signal] : []),
    ])
    try {
      if (stopped.aborted || clock.now() >= endsAt) {
        return { kind: 'failure', failure: 'timeout' }
      }
      const peer = await catalogPeer(provider, stopped, endsAt)
      if (!peer) {
        return stopped.aborted || clock.now() >= endsAt
          ? { kind: 'failure', failure: 'timeout' }
          : absentCatalog(provider)
      }
      const [socket, frames] = peer
      // A signal that ended while the peer was taken never fires its listener, so nothing is sent.
      if (stopped.aborted || clock.now() >= endsAt) {
        catalogPeers[provider].set(socket, frames)
        catalogBorrowed[provider]--
        return { kind: 'failure', failure: 'timeout' }
      }

      const abandon = () => socket.destroy()

      stopped.addEventListener('abort', abandon, { once: true })
      try {
        const withinMs = Math.max(0, Math.floor(endsAt - clock.now() - GUEST_ANSWER_MARGIN_MS))
        const request = {
          catalog: 'read',
          within_ms: withinMs,
          method,
          version_id: versionId,
        }
        await frames.send(request, CATALOG_FRAME_BYTES)
        const frame = await frames.read(CATALOG_FRAME_BYTES).catch((error: unknown) => {
          // An oversized or unparsable frame; a lost connection is unavailable instead.
          if (error instanceof SyntaxError || (error as Error).message === 'invalid_runner_frame') {
            return undefined
          }
          throw error
        })
        if (stopped.aborted || clock.now() >= endsAt) {
          throw new Error('catalog_timeout')
        }
        const answer = frame ? catalogAnswer(frame, versionId) : undefined
        if (!answer) {
          socket.destroy()
          return { kind: 'failure', failure: 'malformed' }
        }
        catalogPeers[provider].set(socket, frames)
        return answer
      } catch {
        socket.destroy()
        return {
          kind: 'failure',
          failure: stopped.aborted || clock.now() >= endsAt ? 'timeout' : 'unavailable',
        }
      } finally {
        stopped.removeEventListener('abort', abandon)
        catalogBorrowed[provider]--
      }
    } finally {
      cancelDeadline()
    }
  }

  /** As `absentCommand`: a service known to be outdated reads so before an unreachable VM. */
  function absentReason(provider: StatusProvider): BridgeStatusUnknownReason {
    if (outdated.status.has(provider)) {
      return 'guest_outdated'
    }
    if (!vmReachable()) {
      return 'vm_unreachable'
    }
    return 'service_unavailable'
  }

  // Status connections a read has taken and not yet returned or destroyed, per provider.
  const borrowed = { claude: 0, codex: 0 }

  /**
   * An idle status connection, waited for briefly when there is none; but one another read has
   * borrowed comes back when that read ends, so it is waited for while this read's own deadline
   * still leaves the guest time to answer.
   */
  async function statusPeer(provider: StatusProvider, signal: AbortSignal, endsAt: number) {
    const shortWaitUntil = clock.now() + statusTiming.peerWaitMs
    const borrowedWaitUntil = endsAt - GUEST_ANSWER_MARGIN_MS - MIN_STATUS_WITHIN_MS
    for (;;) {
      if (clock.now() >= endsAt || signal.aborted) {
        return undefined
      }
      const peer = statusPeers[provider].entries().next()
      if (!peer.done) {
        statusPeers[provider].delete(peer.value[0])
        borrowed[provider]++
        return peer.value
      }
      const until = Math.min(endsAt, borrowed[provider] > 0 ? borrowedWaitUntil : shortWaitUntil)
      if (clock.now() >= until) {
        return undefined
      }
      await sleep(Math.min(25, Math.ceil(until - clock.now())), { signal }).catch(() => {})
    }
  }

  async function readProvider(
    provider: StatusProvider,
    endsAt: number,
    refresh: boolean,
    version?: string,
  ): Promise<ClaudeBridgeStatus | CodexBridgeStatus> {
    if (clock.now() >= endsAt) {
      return { state: 'unknown', reason: 'timeout' }
    }
    const deadline = new AbortController()
    const cancelDeadline = armDeadline(endsAt, () => deadline.abort(), true)
    try {
      const peer = await statusPeer(provider, deadline.signal, endsAt)
      if (!peer) {
        return {
          state: 'unknown',
          reason:
            deadline.signal.aborted || clock.now() >= endsAt ? 'timeout' : absentReason(provider),
        }
      }
      const [socket, frames] = peer
      if (deadline.signal.aborted || clock.now() >= endsAt) {
        statusPeers[provider].set(socket, frames)
        borrowed[provider]--
        return { state: 'unknown', reason: 'timeout' }
      }

      // Abandoning the read closes its connection, which stops the guest's work on it.
      const abandon = () => socket.destroy()

      deadline.signal.addEventListener('abort', abandon, { once: true })
      try {
        // The guest finishes, its cleanup included, before this read gives up on it.
        const withinMs = Math.max(0, Math.floor(endsAt - clock.now() - GUEST_ANSWER_MARGIN_MS))
        // Only Codex answers from an earlier check; Claude reads its store on every request.
        const request = refresh && provider === 'codex' ? { refresh: true } : {}
        const observe = options?.beginObservation?.(provider, 'subscription')
        if (deadline.signal.aborted || clock.now() >= endsAt) {
          statusPeers[provider].set(socket, frames)
          return { state: 'unknown', reason: 'timeout' }
        }
        await frames.send(
          { status: true, within_ms: withinMs, ...request, version_id: version },
          STATUS_FRAME_LIMIT,
        )
        const answer = await frames.read(STATUS_FRAME_LIMIT)
        if (deadline.signal.aborted || clock.now() >= endsAt) {
          throw new Error('status_timeout')
        }
        if (!('provider_status' in answer) || Object.keys(answer).length !== 1) {
          throw new Error('invalid_provider_status')
        }
        const status = guestProviderStatus(provider, answer.provider_status)
        if ('default' in status) {
          const expected = version ?? status.default.version_id
          if (status.version_id !== null && status.version_id !== expected) {
            throw new Error('unexpected_status_version')
          }
          // TODO(#999): this database wait is not bounded by the read deadline.
          await observe?.(status.default)
        }
        if (deadline.signal.aborted || clock.now() >= endsAt) {
          throw new Error('status_timeout')
        }
        statusPeers[provider].set(socket, frames)
        const view = bridgeStatus(status, clock.epochMs())
        if (options?.selectVersion && 'default' in status && view.state !== 'unknown') {
          return { ...view, version_id: version ?? status.default.version_id }
        }
        return view
      } catch {
        socket.destroy()
        return {
          state: 'unknown',
          reason:
            deadline.signal.aborted || clock.now() >= endsAt ? 'timeout' : 'service_unavailable',
        }
      } finally {
        deadline.signal.removeEventListener('abort', abandon)
        borrowed[provider]--
      }
    } finally {
      cancelDeadline()
    }
  }

  const reads = new Map<string, Promise<ClaudeBridgeStatus | CodexBridgeStatus>>()

  /**
   * Concurrent plain callers share one read per provider, each bounding its own wait by its own
   * `endsAt` without cancelling the shared read. A Check again reads anew, waiting for the status
   * connection a read in flight returns.
   */
  async function sharedRead(
    provider: StatusProvider,
    endsAt: number,
    refresh: boolean,
  ): Promise<ClaudeBridgeStatus | CodexBridgeStatus> {
    if (clock.now() >= endsAt) {
      return { state: 'unknown', reason: 'timeout' }
    }
    // TODO(#999): the version lookup and a refresh read are not bounded by this caller's deadline.
    const version = await options?.selectVersion?.({ provider, authentication: 'subscription' })
    if (clock.now() >= endsAt) {
      return { state: 'unknown', reason: 'timeout' }
    }
    if (version === null) {
      const checked_at = clock.wallNow().toISOString()
      return provider === 'claude'
        ? { state: 'not_saved', revision: '', checked_at, version_id: null }
        : { state: 'signed_out', refreshing: false, checked_at, version_id: null }
    }
    // Check again never joins a read in flight, which may predate a sign-in change.
    if (refresh) {
      return readProvider(provider, endsAt, true, version)
    }
    const key = provider + (version ?? 'default')
    let read = reads.get(key)
    if (!read) {
      read = readProvider(provider, endsAt, refresh, version).finally(() => reads.delete(key))
      void read.catch(() => {})
      reads.set(key, read)
    }
    let cancelWait: (() => void) | undefined
    const timedOut = new Promise<ClaudeBridgeStatus | CodexBridgeStatus>((resolve) => {
      cancelWait = armDeadline(endsAt, () => resolve({ state: 'unknown', reason: 'timeout' }), true)
    })
    try {
      const result = await Promise.race([read, timedOut])
      return clock.now() >= endsAt ? { state: 'unknown', reason: 'timeout' } : result
    } finally {
      cancelWait?.()
    }
  }

  /**
   * Reads both providers at once, each within its own deadline, shortened to `budgetMs` or the
   * caller's absolute monotonic `workDeadline`. `refresh` asks Codex to start a fresh check; its
   * answer still comes from the last one.
   */
  async function providerStatus(
    budgetMs?: number,
    refresh = false,
    workDeadline?: number,
  ): Promise<BridgeProviderStatuses> {
    const now = clock.now()
    const maxEndsAt = now + statusTiming.deadlineMs
    const endsAt =
      workDeadline !== undefined
        ? Math.min(maxEndsAt, workDeadline)
        : now + Math.max(0, Math.min(statusTiming.deadlineMs, budgetMs ?? Infinity))
    const [claude, codex] = await Promise.all([
      sharedRead('claude', endsAt, false),
      sharedRead('codex', endsAt, refresh),
    ])
    // Each guest answer was checked against its own provider's shapes.
    return { claude: claude as ClaudeBridgeStatus, codex: codex as CodexBridgeStatus }
  }

  const transports = new Set<Socket>()
  // Closing the bridge ends every wait for a peer, so a stopping worker isn't held by one.
  const closing = new AbortController()
  // Only `close` ends the bridge's life; `endProofWaits` leaves turns that haven't started alone.
  const lifetime = new AbortController()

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
   * unreadable command or no peer before `signal` ends, does not.
   */
  async function confirmReaped(commandText: string, signal: AbortSignal) {
    let command: unknown
    try {
      command = JSON.parse(commandText)
    } catch {
      return false
    }
    if (!isRecord(command) || !isRecord(command.manifest)) {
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
      const credentialVersion =
        route.kind && options?.selectVersion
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
    const client = new Client({ name: 'shared-vm', version: '1' })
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
    // Asked for only from a guest that offers it, for a turn whose runner keeps a record.
    const rawOutput = context.rawOutput
    const selection = context.manifest.agent
    const trailer = rawOutput && selection && trailerPeers.has(socket) ? rawOutput : undefined
    // Set once the trailer reader owns the connection; nothing here closes it after that.
    let handedOff = false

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
      if (context.manifest.profile_id === 'synthetic-session/1') {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(turn.toolUrl), {
            requestInit: { headers: { Authorization: 'Bearer ' + turn.capability } },
          }),
        )
      }
      context.signal.throwIfAborted()
      // Committed before the guest can start anything, so a restart can ask about this command;
      // the keeper's removal record of its run answers even if the guest never read it.
      const mounted =
        route.kind && lane.version_id ? { ...route.kind, version_id: lane.version_id } : undefined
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
        // The cutoff goes beside the recorded command, as the time left when it is sent.
        await frames.send(
          trailer
            ? { ...command, [RAW_OUTPUT_FIELD]: { cutoff_ms: remainingMs(trailer.cutoff) } }
            : command,
        )
      }

      await (context.sendGate ? context.sendGate(send) : send())
      for (;;) {
        const msg = await frames.read()
        context.signal.throwIfAborted()
        const end = readFinalFrame(msg, context.manifest.agent?.provider, reportDrop)
        if (end && end.outcome !== 'done') {
          dispatched = false
          handOff()
          throw turnEndError(end)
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
            if (release.viewSeq !== undefined) {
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
              return
            }
            if (!options?.confirmEvidence) {
              throw new Error('unexpected_evidence_release')
            }
            options.confirmEvidence(
              context.identity.lineage,
              release.version,
              release.page === undefined
                ? undefined
                : { attemptId: context.identity.attemptId, page: release.page },
            )
          })
          await frames.send({ ok: true })
          continue
        }
        if (msg.nextDelivery === true) {
          const item = await turn.nextDelivery()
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
        if (typeof msg.mcp === 'string' && vmAgentProfile(context.manifest.profile_id)) {
          if (releaseCommit) {
            // So a citation right after a fetch finds the view released, unless the commit is slow.
            const held = releaseCommit
            releaseCommit = undefined
            const holdStop = new AbortController()
            try {
              await Promise.race([
                held,
                sleep(options?.releaseHoldMs ?? RELEASE_HOLD_MS, {
                  signal: holdStop.signal,
                  unref: true,
                }).catch(() => {}),
              ])
            } finally {
              holdStop.abort()
            }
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
        if (msg.started === true && context.manifest.profile_id === 'synthetic-session/1') {
          admitProvider()
          await turn.onStarted({
            providerSessionId: 'synthetic-' + context.manifest.batch_id,
            actualModel: 'synthetic',
          })
          await frames.send({ ok: true })
          continue
        }
        if (
          context.manifest.profile_id !== 'synthetic-session/1' ||
          typeof msg.tool !== 'string' ||
          !turn.tools.includes(msg.tool) ||
          !msg.args ||
          typeof msg.args !== 'object' ||
          Array.isArray(msg.args)
        ) {
          throw new Error('runner_tool_refused')
        }
        const result = await client.callTool({
          name: msg.tool,
          arguments: msg.args as Record<string, unknown>,
        })
        await frames.send({ result: result.structuredContent })
      }
    } catch (error) {
      if (dispatched) {
        socket.destroy()
        const cancelled = context.signal.aborted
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
          ).finally(() => {
            probeTimeout.cancel()
            probe.leave()
          })
          if (answer?.terminalOutcome === 'worker_removed') {
            throw new NativeSessionError('agent_process_failed')
          }
          const end = answer && readProbeAnswer(answer, reportDrop)
          if (end?.outcome === 'done') {
            return
          }
          if (end) {
            throw turnEndError(end)
          }
        }
        // TODO(#441): the session's failure is an interruption with no causes; only the log keeps this one.
        throw new ResearchReapPendingError({ cause: error })
      }
      throw error
    } finally {
      context.signal.removeEventListener('abort', stop)
      if (!handedOff) {
        socket.destroy()
      }
      await client.close()
    }
  }

  return {
    driver,
    confirmReaped,
    /** Ends every wait for a removal proof, leaving connections open; `close` does this too. */
    endProofWaits() {
      closing.abort()
    },
    providerStatus,
    modelCatalog,
    credentialCommand,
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

/**
 * The guest's answer to a read with `versionId`, or undefined for any other shape, or a list read
 * with another version.
 */
function catalogAnswer(frame: Record<string, unknown>, versionId: string) {
  let answer: BridgeCatalogAnswer
  try {
    answer = guestCatalogAnswer(frame)
  } catch {
    return undefined
  }
  if (answer.kind === 'read' && answer.read.versionId !== versionId) {
    return undefined
  }
  return answer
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

type GuestRoute = ReturnType<typeof guestRoute>

function routeKey(route: { providerRoute: unknown; toolWorker: boolean }) {
  return `${String(route.providerRoute ?? 'none')}:${route.toolWorker ? 'tools' : 'plain'}`
}

/** The guest route a manifest needs: a tool worker for `/3` and `/4`, and its credential relay if any. */
function guestRoute(manifest: { profile_id?: unknown; agent?: unknown }) {
  const profile = manifest.profile_id
  const agent = isRecord(manifest.agent) ? manifest.agent : undefined
  const selected =
    vmAgentProfile(profile) &&
    (agent?.provider === 'claude' || agent?.provider === 'codex') &&
    (agent.authentication === 'api_key' || agent.authentication === 'subscription')
      ? ({ provider: agent.provider, authentication: agent.authentication } as const)
      : undefined
  return {
    toolWorker: vmToolProfile(profile),
    kind: selected,
    providerRoute: selected && providerRoute(selected.provider, selected.authentication),
  }
}

/** `receivedAt` dates a guest's answer; Codex's comes from a check `age_ms` before it. */
function bridgeStatus(
  status: GuestProviderStatus,
  receivedAt: number,
): ClaudeBridgeStatus | CodexBridgeStatus {
  const received = new Date(receivedAt).toISOString()
  switch (status.state) {
    case 'busy':
    case 'timeout':
    case 'checking':
      return { state: 'unknown', reason: status.state }
    case 'unavailable':
      return { state: 'unknown', reason: 'service_unavailable' }
    case 'saved':
      return {
        state: status.state,
        revision: status.revision,
        saved_at: status.saved_at,
        checked_at: received,
      }
    case 'not_saved':
      return { state: status.state, revision: status.revision, checked_at: received }
    case 'signed_in':
    case 'signed_out':
    case 'signing_in':
      return {
        state: status.state,
        checked_at: new Date(receivedAt - status.age_ms).toISOString(),
        refreshing: status.refreshing,
      }
  }
}

async function probeTerminal(
  available: (probe: boolean) => [TLSSocket, Frames] | undefined,
  idle: Map<TLSSocket, Frames>,
  command: Record<string, unknown>,
  deadline: AbortSignal,
  requireReap = false,
) {
  let claimed: TLSSocket | undefined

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
        })
        const answer = await frames.read()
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

/**
 * Fires `onExpire` once `clock.now() >= deadline`, rounding waits up with `Math.ceil` and
 * rearming if a timer fires early. Returns a cancel function.
 */
function armDeadline(deadline: number, onExpire: () => void, unref = true) {
  let cancel: (() => void) | undefined
  let cancelled = false

  const schedule = () => {
    if (cancelled) {
      return
    }
    const remaining = deadline - clock.now()
    if (remaining <= 0) {
      onExpire()
      return
    }
    cancel = clock.after(
      Math.ceil(remaining),
      () => {
        cancel = undefined
        schedule()
      },
      { unref },
    )
  }

  schedule()
  return () => {
    cancelled = true
    cancel?.()
    cancel = undefined
  }
}
