import { clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import { log } from '#/events/log.ts'

/** Who asked the coordinator for a guest: a turn's acquisition (by its sample ID) or a probe. */
export type GuestAsker = { kind: 'turn'; sampleId: string } | { kind: 'probe' }

/** One guest the coordinator asked a relay to start, as its timing events name it. */
export interface GuestLaunch {
  launchId: string
  peer: string
  askedBy: GuestAsker
}

export type TimingEvent =
  'vm_guest_go' | 'vm_guest_greeted' | 'vm_turn_acquiring' | 'vm_turn_admitted'

/**
 * Who started the guest a turn was admitted on. Each guest now serves only the waiter it was
 * started for, so an admitted turn's is always `this_attempt`; the others name older starts.
 */
export type StartedBy = 'this_attempt' | 'another_attempt' | 'probe' | 'older_relay'

/** What a timing event may carry beside its `at_ms`; waits pair by `sample_id` or `launch_id`. */
export interface TimingFields {
  sample_id?: string
  launch_id?: string
  route?: string
  peer?: string
  asked_by?: string
  started_by?: string
  was_idle?: boolean
}

/** Records one timing event at a monotonic `at_ms`. */
export function timingEvent(event: TimingEvent, fields: TimingFields) {
  const atMs = Math.round(clock.now() * 10) / 10
  log.info({ event, at_ms: atMs, ...fields })
}

/** One acquisition's ID: a retried turn gets a new one, so each wait pairs with its admission. */
export function newSampleId() {
  return randomUUID()
}

export function newGuestLaunch(peer: string, askedBy: GuestAsker): GuestLaunch {
  return { launchId: randomUUID(), peer, askedBy }
}

/** The fields a guest launch's events carry. */
export function launchFields(launch: GuestLaunch) {
  return {
    launch_id: launch.launchId,
    peer: launch.peer,
    asked_by: launch.askedBy.kind,
    ...(launch.askedBy.kind === 'turn' ? { sample_id: launch.askedBy.sampleId } : {}),
  }
}

export function startedBy(launch: GuestLaunch | undefined, sampleId: string): StartedBy {
  if (!launch) {
    return 'older_relay'
  }
  if (launch.askedBy.kind === 'probe') {
    return 'probe'
  }
  return launch.askedBy.sampleId === sampleId ? 'this_attempt' : 'another_attempt'
}
