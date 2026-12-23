import type { TLSSocket } from 'node:tls'
import { armDeadline, clock, sleep } from '#/time/clock.ts'
import type { Frames } from '#/agents/shared-vm/frames.ts'
import {
  guestProviderStatus,
  MIN_STATUS_WITHIN_MS,
  STATUS_FRAME_LIMIT,
  type GuestProviderStatus,
  type StatusProvider,
} from '#/agents/shared-vm/provider-status.ts'
import { serviceProvider } from './greeting.ts'
import { GUEST_ANSWER_MARGIN_MS, MAX_STATUS_PEERS_PER_PROVIDER } from './limits.ts'
import type { BeginObservation, BridgePeers } from './peers.ts'

/** How long a provider status read may take, and how much of that may go to finding its peer. */
export interface StatusTiming {
  deadlineMs: number
  peerWaitMs: number
}

/** Under the API's 2 s request, leaving it time to answer. */
export const STATUS_TIMING: StatusTiming = { deadlineMs: 1800, peerWaitMs: 500 }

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
      saved_at: string | null
      checked_at: string
    }
  | { state: 'not_saved'; version_id?: string | null; checked_at: string }
  | UnknownStatus
export type CodexBridgeStatus =
  | {
      state: 'signed_in' | 'signed_out'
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

export interface StatusServiceOptions {
  beginObservation?: BeginObservation
  /** The version in use, or null when the user removed this credential. */
  selectVersion?: (kind: {
    provider: StatusProvider
    authentication: 'subscription'
  }) => Promise<string | null | undefined>
}

/** Sign-in status read from each provider's paired guest. */
export class StatusService {
  private readonly statusSockets = new Set<TLSSocket>()
  private readonly statusProvider = new WeakMap<TLSSocket, StatusProvider>()
  private readonly statusPeers = {
    claude: new Map<TLSSocket, Frames>(),
    codex: new Map<TLSSocket, Frames>(),
  }
  // Providers whose latest connection greeted with an earlier version of this service's protocol;
  // a current connection for the provider clears the mark.
  private readonly outdated = new Set<StatusProvider>()
  // Status connections a read has taken and not yet returned or destroyed, per provider.
  private readonly borrowed = { claude: 0, codex: 0 }
  private readonly reads = new Map<string, Promise<ClaudeBridgeStatus | CodexBridgeStatus>>()

  constructor(
    private readonly peers: BridgePeers,
    private readonly statusTiming: StatusTiming,
    private readonly options?: StatusServiceOptions,
  ) {}

  /** A status connection carries reads only; it never enters the turn pool. */
  admit(socket: TLSSocket, frames: Frames, greeting: Record<string, unknown>) {
    const { statusPeers, statusSockets, statusProvider } = this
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
    this.outdated.delete(provider)
  }

  /** Its latest guest greeted with an earlier version of this service's protocol. */
  markOutdated(provider: StatusProvider) {
    this.outdated.add(provider)
  }

  forget(socket: TLSSocket) {
    this.statusSockets.delete(socket)
    this.statusPeers.claude.delete(socket)
    this.statusPeers.codex.delete(socket)
  }

  /** As `CommandService` answers: a service known to be outdated reads so before an unreachable VM. */
  private absentReason(provider: StatusProvider): BridgeStatusUnknownReason {
    if (this.outdated.has(provider)) {
      return 'guest_outdated'
    }
    if (!this.peers.vmReachable()) {
      return 'vm_unreachable'
    }
    return 'service_unavailable'
  }

  /**
   * An idle status connection, waited for briefly when there is none; but one another read has
   * borrowed comes back when that read ends, so it is waited for while this read's own deadline
   * still leaves the guest time to answer.
   */
  private async statusPeer(provider: StatusProvider, signal: AbortSignal, endsAt: number) {
    const { statusPeers, borrowed, statusTiming } = this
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

  private async readProvider(
    provider: StatusProvider,
    endsAt: number,
    version?: string,
  ): Promise<ClaudeBridgeStatus | CodexBridgeStatus> {
    const { statusPeers, borrowed, options } = this
    if (clock.now() >= endsAt) {
      return { state: 'unknown', reason: 'timeout' }
    }
    const deadline = new AbortController()
    const cancelDeadline = armDeadline(endsAt, () => deadline.abort(), true)
    try {
      const peer = await this.statusPeer(provider, deadline.signal, endsAt)
      if (!peer) {
        return {
          state: 'unknown',
          reason:
            deadline.signal.aborted || clock.now() >= endsAt
              ? 'timeout'
              : this.absentReason(provider),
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
        const observe = options?.beginObservation?.(provider, 'subscription')
        if (deadline.signal.aborted || clock.now() >= endsAt) {
          statusPeers[provider].set(socket, frames)
          return { state: 'unknown', reason: 'timeout' }
        }
        await frames.send(
          { status: true, within_ms: withinMs, version_id: version },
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
        // TODO(#1212): the connection may have closed during the database wait.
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

  /**
   * Concurrent plain callers share one read per provider, each bounding its own wait by its own
   * `endsAt` without cancelling the shared read. A Check again reads anew, waiting for the status
   * connection a read in flight returns.
   */
  private async sharedRead(
    provider: StatusProvider,
    endsAt: number,
    alone: boolean,
  ): Promise<ClaudeBridgeStatus | CodexBridgeStatus> {
    const { reads, options } = this
    if (clock.now() >= endsAt) {
      return { state: 'unknown', reason: 'timeout' }
    }
    // TODO(#999): the version lookup and a read alone are not bounded by this caller's deadline.
    const version = await options?.selectVersion?.({ provider, authentication: 'subscription' })
    if (clock.now() >= endsAt) {
      return { state: 'unknown', reason: 'timeout' }
    }
    if (version === null) {
      const checked_at = clock.wallNow().toISOString()
      return provider === 'claude'
        ? { state: 'not_saved', checked_at, version_id: null }
        : { state: 'signed_out', refreshing: false, checked_at, version_id: null }
    }
    // A read in flight may predate the credential change or check this one follows.
    if (alone) {
      return this.readProvider(provider, endsAt, version)
    }
    const key = provider + (version ?? 'default')
    let read = reads.get(key)
    if (!read) {
      read = this.readProvider(provider, endsAt, version).finally(() => reads.delete(key))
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
   * caller's absolute monotonic `workDeadline`. `alone` has Codex, which answers from its last
   * check, share no read in flight; a Claude read is of the version in use when it began.
   */
  async providerStatus(
    budgetMs?: number,
    alone = false,
    workDeadline?: number,
  ): Promise<BridgeProviderStatuses> {
    const { statusTiming } = this
    const now = clock.now()
    const maxEndsAt = now + statusTiming.deadlineMs
    const endsAt =
      workDeadline !== undefined
        ? Math.min(maxEndsAt, workDeadline)
        : now + Math.max(0, Math.min(statusTiming.deadlineMs, budgetMs ?? Infinity))
    const [claude, codex] = await Promise.all([
      this.sharedRead('claude', endsAt, false),
      this.sharedRead('codex', endsAt, alone),
    ])
    // Each guest answer was checked against its own provider's shapes.
    return { claude: claude as ClaudeBridgeStatus, codex: codex as CodexBridgeStatus }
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
        saved_at: status.saved_at,
        checked_at: received,
      }
    case 'not_saved':
      return { state: status.state, checked_at: received }
    case 'signed_in':
    case 'signed_out':
      return {
        state: status.state,
        checked_at: new Date(receivedAt - status.age_ms).toISOString(),
        refreshing: status.refreshing,
      }
  }
}
