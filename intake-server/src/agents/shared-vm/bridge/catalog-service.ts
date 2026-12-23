import type { TLSSocket } from 'node:tls'
import { armDeadline, clock, sleep } from '#/time/clock.ts'
import type { Frames } from '#/agents/shared-vm/frames.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import {
  CATALOG_FRAME_BYTES,
  CATALOG_READ_MS,
  guestCatalogAnswer,
  type GuestCatalogAnswer,
} from '#/agents/shared-vm/model-catalog.ts'
import { serviceProvider } from './greeting.ts'
import { GUEST_ANSWER_MARGIN_MS, MAX_CATALOG_PEERS_PER_PROVIDER } from './limits.ts'
import type { BridgePeers } from './peers.ts'

/** How long a catalogue read may take, and the wait for a peer. */
export interface CatalogTiming {
  readMs: number
  peerWaitMs: number
}

export const CATALOG_TIMING: CatalogTiming = {
  readMs: CATALOG_READ_MS,
  peerWaitMs: 500,
}

/** What a catalogue request got: the guest's answer, or why there was none. */
export type BridgeCatalogAnswer = GuestCatalogAnswer

/** Model lists read from each provider's paired guest. */
export class CatalogService {
  private readonly catalogSockets = new Set<TLSSocket>()
  private readonly catalogPeers = {
    claude: new Map<TLSSocket, Frames>(),
    codex: new Map<TLSSocket, Frames>(),
  }
  // Providers whose latest connection greeted with an earlier version of this service's protocol;
  // a current connection for the provider clears the mark.
  private readonly outdated = new Set<StatusProvider>()
  // Catalogue connections a request has taken and not yet returned or destroyed, per provider.
  private readonly catalogBorrowed = { claude: 0, codex: 0 }

  /** `closing` ends every read under way when the bridge closes. */
  constructor(
    private readonly peers: BridgePeers,
    private readonly catalogTiming: CatalogTiming,
    private readonly closing: Pick<AbortController, 'signal'>,
  ) {}

  /** A catalogue connection carries reads only, under its own allowance per provider. */
  admit(socket: TLSSocket, frames: Frames, greeting: Record<string, unknown>) {
    const { catalogPeers, catalogSockets, catalogBorrowed } = this
    const provider = serviceProvider(greeting)
    if (catalogPeers[provider].size + catalogBorrowed[provider] >= MAX_CATALOG_PEERS_PER_PROVIDER) {
      throw new Error('runner_capacity')
    }
    catalogSockets.add(socket)
    socket.setTimeout(0)
    catalogPeers[provider].set(socket, frames)
    this.outdated.delete(provider)
  }

  /** Its latest guest greeted with an earlier version of this service's protocol. */
  markOutdated(provider: StatusProvider) {
    this.outdated.add(provider)
  }

  forget(socket: TLSSocket) {
    this.catalogSockets.delete(socket)
    this.catalogPeers.claude.delete(socket)
    this.catalogPeers.codex.delete(socket)
  }

  /** As `CommandService` answers: a service known to be outdated reads so before an unreachable VM. */
  private absentCatalog(provider: StatusProvider): BridgeCatalogAnswer {
    if (this.outdated.has(provider)) {
      return { kind: 'failure', failure: 'guest_outdated' }
    }
    if (this.peers.size === 0) {
      return { kind: 'failure', failure: 'vm_unreachable' }
    }
    return { kind: 'failure', failure: 'unavailable' }
  }

  /** An idle catalogue connection, waited for as `StatusService` waits for a status one. */
  private async catalogPeer(provider: StatusProvider, signal: AbortSignal, endsAt: number) {
    const { catalogPeers, catalogBorrowed, catalogTiming } = this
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
  async modelCatalog(
    provider: StatusProvider,
    versionId: string,
    signal?: AbortSignal,
    method: 'subscription' | 'api_key' = 'subscription',
  ): Promise<BridgeCatalogAnswer> {
    const { catalogPeers, catalogBorrowed, catalogTiming, closing } = this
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
      const peer = await this.catalogPeer(provider, stopped, endsAt)
      if (!peer) {
        return stopped.aborted || clock.now() >= endsAt
          ? { kind: 'failure', failure: 'timeout' }
          : this.absentCatalog(provider)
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
