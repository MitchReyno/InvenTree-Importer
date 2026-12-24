import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { protocol } from '#/agents/shared-vm/frames.ts'
import { routeKey, type GuestRoute } from '#/agents/shared-vm/guest-route.ts'
import { laneBinding, providerRoute, type LaneRoute } from '#/agents/shared-vm/lane-binding.ts'
import type { LaneWaiter } from '#/agents/shared-vm/lane-offers.ts'
import { RAW_OUTPUT_FIELD } from '#/agents/shared-vm/raw-output-trailer.ts'
import { speaksTurnFaults, TURN_FAULTS_FIELD } from '#/agents/shared-vm/turns/turn-faults.ts'

/** The provider route a turn greeting names, if any. A greeting that names two is refused. */
function greetedRoute(greeting: Record<string, unknown>): LaneRoute | undefined {
  const claude = greeting.claudeSubscription === true
  const codex = greeting.codexSubscription === true
  const keyProvider = greeting.apiKeyProvider
  if (keyProvider !== undefined) {
    if ((keyProvider !== 'claude' && keyProvider !== 'codex') || claude || codex) {
      throw new Error('runner_lane_mismatch')
    }
    return providerRoute(keyProvider, 'api_key')
  }
  if (claude && codex) {
    throw new Error('runner_lane_mismatch')
  }
  if (claude) {
    return 'claude'
  }
  return codex ? 'codex' : undefined
}

/** What each turn connection's guest said it can do when it greeted. */
export class TurnPeers<Peer extends object> {
  /** Guests that confirm a removed worker, which only a command that names no run needs. */
  readonly reap = new WeakSet<Peer>()
  readonly probe = new WeakSet<Peer>()
  /** Guests that send a turn's raw output record after its final frame when asked. */
  readonly trailer = new WeakSet<Peer>()
  /** Guests that say why they refuse, and that take a failed inbox read as a reply. */
  readonly faults = new WeakSet<Peer>()
  private readonly routes = new WeakMap<Peer, LaneRoute>()

  /** Notes what a turn greeting offers. Throws for a guest that must not receive a command. */
  greet(peer: Peer, greeting: Record<string, unknown>) {
    // Its service flags say nothing about support: each service's own connection decides it.
    const route = greetedRoute(greeting)
    // Only a tool worker's supervisor runs turns.
    if (greeting.builtinTools !== true) {
      throw new Error('runner_lane_mismatch')
    }
    // An older supervisor would ignore protected_hosts and the sealed web setting, so it
    // never receives a command.
    if (greeting.turnPolicy !== true) {
      throw new Error('runner_turn_policy_unsupported')
    }
    if (greeting.evidenceRelease !== 1 || greeting.evidenceFiles !== true) {
      throw new Error('runner_evidence_release_unsupported')
    }
    if (greeting.ready !== protocol) {
      throw new Error('runner_protocol_mismatch')
    }
    if (route) {
      this.routes.set(peer, route)
    }
    if (greeting.terminalProbe === true) {
      this.probe.add(peer)
      if (greeting.reapProof === true) {
        this.reap.add(peer)
      }
    }
    if (greeting[RAW_OUTPUT_FIELD] === true) {
      this.trailer.add(peer)
    }
    if (speaksTurnFaults(greeting[TURN_FAULTS_FIELD])) {
      this.faults.add(peer)
    }
  }

  /** The lane a guest greeted with, which must be the one its waiter's offer was started for. */
  boundLane(peer: Peer, lane: unknown, waiter: LaneWaiter) {
    const binding = laneBinding(lane)
    const boundKey = routeKey({ providerRoute: binding.route })
    if (binding.selector !== waiter.selector || boundKey !== waiter.route) {
      throw new Error('runner_lane_mismatch')
    }
    if (this.routeKey(peer) !== boundKey) {
      throw new Error('runner_lane_mismatch')
    }
    return binding
  }

  /** Whether an admitted turn connection serves `route`. */
  serves(peer: Peer, route: GuestRoute) {
    return this.routes.get(peer) === route.providerRoute
  }

  routeKey(peer: Peer) {
    return routeKey({ providerRoute: this.routes.get(peer) })
  }
}

/** What a turn saw of its route's relay by the end of its wait for a connection. */
export interface RouteWait {
  /** A connection or lane offer of the route was open at some point. */
  relaySeen: boolean
  /** One of its guests failed to start, or is still starting. */
  startsFailed: boolean
  /** One of its guests greeted during the wait. */
  greeted: boolean
  /** A connection of the route is open, so another turn has it. */
  busy: boolean
}

/**
 * Why a turn got no connection. Its route's connections were all busy, so it waits in the queue,
 * or its relay isn't running. A relay none of whose guests greeted during the whole wait, one
 * failing or still starting at its end, can't run turns now either.
 */
export function noConnection({ relaySeen, startsFailed, greeted, busy }: RouteWait) {
  const unusable = startsFailed && !greeted && !busy
  return relaySeen && !unusable
    ? new SessionCapacityUnavailable()
    : new NativeSessionError('agent_vm_unavailable')
}
