import { clock } from '#/time/clock.ts'
import type { Socket } from 'node:net'
import { isEarlierVersion } from './guest-services.ts'
import type { LaneSelector } from './lane-binding.ts'

/**
 * A connection's loopback peer, which identifies it while it is open; a TLS socket reports its
 * transport's, so a started offer is found again once its guest has been admitted.
 */
export function peerKey(socket: { remoteAddress?: string; remotePort?: number }) {
  return `${socket.remoteAddress ?? ''}:${socket.remotePort ?? ''}`
}

/**
 * What the coordinator writes on an offer to have its relay start the guest for one waiter, naming
 * what the turn keeper mounts (`relay.mjs`, `START_LINE`).
 */
export function laneStart(selector: LaneSelector) {
  return `go ${selector}\n`
}

/** An offer line is short; anything longer is refused. */
export const MAX_OFFER_BYTES = 64

/** The offer protocol a current relay writes (`relay.mjs`, `LANE_OFFER`). */
const LANE_PROTOCOL = 'bench-lane/2'

/** What a current offer says after its protocol: provider, sign-in method and kind of guest. */
const CURRENT_OFFER =
  /^(?:(claude|codex) (subscription|api_key) (tools|plain)|(none) none (plain))$/

/** What an earlier relay's offer says after its protocol: its provider and the kind of guest. */
const EARLIER_OFFER = /^(claude|codex|none) (tools|plain)$/

/**
 * The route key a relay lane's offer names, as `routeKey` in the coordinator spells it, or
 * undefined. The offer is the first line a lane writes, before any guest exists: `bench-lane/2`,
 * the provider, its sign-in method (`none` with the general relay) and whether its guests have
 * tools.
 */
export function offerRoute(line: string) {
  const prefix = `${LANE_PROTOCOL} `
  if (!line.startsWith(prefix)) {
    return undefined
  }
  const match = CURRENT_OFFER.exec(line.slice(prefix.length))
  if (!match) {
    return undefined
  }
  return `${match[1] ?? 'none'}${match[2] === 'api_key' ? '-key' : ''}:${match[3] ?? match[5]}`
}

/** The route key an earlier relay's offer names, so it can be reported outdated; else undefined. */
export function outdatedOfferRoute(line: string) {
  const [greeted = '', ...rest] = line.split(' ')
  if (!isEarlierVersion(greeted, LANE_PROTOCOL)) {
    return undefined
  }
  const match = EARLIER_OFFER.exec(rest.join(' '))
  return match ? `${match[1]}:${match[2]}` : undefined
}

/**
 * One turn or probe waiting for a guest of its route. A guest is started for exactly one waiter,
 * with the waiter's selector, and only that waiter may use it.
 */
export class LaneWaiter {
  left = false

  constructor(
    readonly route: string,
    readonly selector: LaneSelector,
  ) {}
}

/**
 * Open lane offers and the guests started from them, each for one waiter. A waiter gets at most one
 * starting guest at a time, so polling starts no more.
 */
export class LaneOffers {
  private readonly offers = new Map<string, Set<Socket>>()
  // Guests asked for and not yet admitted, by peer, with the waiter each was started for.
  private readonly starting = new Map<string, { socket: Socket; waiter: LaneWaiter }>()
  private readonly offered = new Map<string, number>()
  // Until when no guest of any route starts: the VM may still be removing one that never greeted.
  private holdUntil: number | undefined
  private readonly failed = new Map<string, number>()

  /**
   * `teardownMs` is how long no other guest starts, on any route, after one closed before it was
   * admitted: its relay may still be starting or removing that guest's containers on the shared
   * VM, and says nothing when they are gone, so this is a time bound rather than a confirmation.
   */
  constructor(
    readonly limit: number,
    private readonly teardownMs: number,
  ) {}

  /** Open offers across routes. */
  get size() {
    let open = 0
    for (const sockets of this.offers.values()) {
      open += sockets.size
    }
    return open
  }

  /** Keeps an offer until it is started or closes. */
  add(route: string, socket: Socket) {
    setOf(this.offers, route).add(socket)
    this.offered.set(route, (this.offered.get(route) ?? 0) + 1)
    socket.once('close', () => this.offers.get(route)?.delete(socket))
  }

  /** Whether the route has an open offer: its relay is running. */
  hasOffer(route: string) {
    return (this.offers.get(route)?.size ?? 0) > 0
  }

  /** Offers ever made for the route, so a waiter sees one that came and went between samples. */
  offersMade(route: string) {
    return this.offered.get(route) ?? 0
  }

  /** Registers a waiter of the route, whose guests start with `selector`, until it leaves. */
  wait(route: string, selector: LaneSelector) {
    return new LaneWaiter(route, selector)
  }

  /**
   * The waiter has gone. A guest starting for it is stopped, since no other waiter may use it, so
   * its containers don't keep starting.
   */
  leave(waiter: LaneWaiter) {
    if (waiter.left) {
      return
    }
    waiter.left = true
    for (const [peer, started] of this.starting) {
      if (started.waiter !== waiter) {
        continue
      }
      // Settled here, not when its close arrives later: the hold is in place before the
      // leaving turn settles, and no later waiter takes this stop for a failed start.
      this.starting.delete(peer)
      this.holdUntil = clock.now() + this.teardownMs
      started.socket.destroy()
    }
  }

  /**
   * The offer to start a guest on for `waiter`, taken from its route's open ones, when the waiter
   * has none starting; undefined otherwise. The caller writes `laneStart` and admits it.
   */
  next(waiter: LaneWaiter) {
    const now = clock.now()
    if (
      waiter.left ||
      this.startingFor(waiter) ||
      (this.holdUntil !== undefined && now < this.holdUntil)
    ) {
      return undefined
    }
    const offer = this.offers.get(waiter.route)?.values().next()
    if (!offer || offer.done) {
      return undefined
    }
    const socket = offer.value
    const peer = peerKey(socket)
    this.offers.get(waiter.route)!.delete(socket)
    const started = { socket, waiter }
    this.starting.set(peer, started)
    socket.once('close', () => {
      // Closed by its relay before it was admitted: a failed start, and its teardown is waited
      // for. One the coordinator stopped itself was settled when it was stopped.
      if (this.starting.get(peer) === started) {
        this.starting.delete(peer)
        this.holdUntil = clock.now() + this.teardownMs
        this.failed.set(waiter.route, (this.failed.get(waiter.route) ?? 0) + 1)
      }
    })
    return socket
  }

  private startingFor(waiter: LaneWaiter) {
    return [...this.starting.values()].some((started) => started.waiter === waiter)
  }

  /** Guests of the route that closed before they were admitted, so far; it only ever grows. */
  failedStarts(route: string) {
    return this.failed.get(route) ?? 0
  }

  /** Whether a guest of the route has been asked for and not yet admitted or closed. */
  hasStarting(route: string) {
    return [...this.starting.values()].some((started) => started.waiter.route === route)
  }

  /** The waiter the connection from `peer` was started for, while it is starting. */
  startedFor(peer: string) {
    return this.starting.get(peer)?.waiter
  }

  /** The guest started for `peer` was admitted; it no longer counts as starting. */
  admitted(peer: string) {
    this.starting.delete(peer)
  }
}

function setOf(map: Map<string, Set<Socket>>, route: string) {
  let set = map.get(route)
  if (!set) {
    set = new Set()
    map.set(route, set)
  }
  return set
}
