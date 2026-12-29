import type { PoolClient } from 'pg'
import type { SessionFailureDto, SessionStateDto } from '@invimport/contracts'
import {
  failureCauseCode,
  NativeSessionError,
  VmWorkerLost,
} from '#/agents/failures/failure-model.ts'
import { retainSessionFailure } from '#/agents/failures/failures.service.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import {
  SessionCapacityUnavailable,
  SessionResumeUnavailable,
} from '#/agents/session/session-adapters.ts'

/**
 * Admission timeouts in a row that put a session back in the queue; the next one fails it. A
 * loaded VM gets two more chances to start the CLI, and a VM that never can stops retrying.
 */
export const MAX_STARTUP_RETRIES = 2

/**
 * Crashed turns in a row that fail a session. A crash is resumable and leaves the items it was
 * given unread, so the wake sweep runs it again: without a limit, a CLI that crashes on one message
 * would run provider turns without end.
 */
export const MAX_CRASHED_TURNS = 3

/** What had stopped the turn when its driver ended. */
export interface TurnSignals {
  /** The turn passed its deadline. */
  expired: boolean
  /** The worker is shutting down. */
  shutdown: boolean
  /** The turn was stopped: by either of those, or as its attempt left `running`. */
  stopped: boolean
  /** Set when the turn was stopped because its attempt's state could not be read. */
  unreadable?: { error: unknown }
}

/** The error a turn's diagnostic describes. */
interface FailureIntent {
  error: unknown
}

/**
 * How a turn's driver ended, with the state it asks for and the failure to describe. `crashed`: the
 * turn was interrupted by its own failure, not by losing or stopping its worker or a cancellation.
 */
export type SettlingTurnEnd =
  /** No free runner connection: nothing was sent, so there is no failure. */
  | { kind: 'unstarted'; next: 'queued'; failure?: undefined }
  /** The CLI didn't accept the session's setup in time. Its failure is kept once retries are spent. */
  | { kind: 'startupTimeout'; next: SessionStateDto; failure: FailureIntent; crashed?: true }
  | { kind: 'ran'; next: SessionStateDto; failure?: FailureIntent; crashed?: true }

export type TurnEnd =
  | SettlingTurnEnd
  /** The child isn't confirmed gone, so the turn can't settle. */
  | { kind: 'reapPending'; failure: FailureIntent }

/** What the settlement transaction read under its locks. */
export type SettlementFacts =
  /** The session's turn or slot is no longer this turn's. */
  | { stale: true }
  /** `live`: the attempt still runs and is its job's current one. */
  | { stale: false; live: boolean; startupTimeouts: number }

/** The ways a turn's settlement can go. */
export type SettlementPath =
  | { kind: 'stale' }
  | { kind: 'requeueUnstarted' }
  | { kind: 'requeueStartupTimeout'; startupTimeouts: number }
  /** `cancelledStartup`: cancelled since its CLI timed out, so the timeout is not the outcome. */
  | { kind: 'settled'; cancelledStartup: boolean }

/** Every path that decides what a turn keeps: settlement's, and the two outside it. */
export type RetentionPath = SettlementPath | { kind: 'reapPending' } | { kind: 'interrupted' }

/** The state a turn that ended with `error` asks for. */
function stateAfter(error: unknown, signals: TurnSignals): SessionStateDto {
  if (error instanceof SessionResumeUnavailable) {
    return 'resume_unavailable'
  }
  if (signals.expired && !signals.shutdown) {
    // The child was reaped (an unconfirmed reap doesn't settle), so the slot can be released.
    return 'failed'
  }
  if (signals.stopped) {
    return 'interrupted'
  }
  if (error instanceof NativeSessionError) {
    // A provider crash is resumable, like a worker restart; refusals are failures.
    if (error.code === 'agent_process_failed' || error.code === 'agent_delivery_failed') {
      return 'interrupted'
    }
    if (error.code === 'agent_login_required') {
      return 'waiting_for_login'
    }
  }
  return 'failed'
}

/** What stopped the turn, when something did; else what its driver threw. */
function failureOf(error: unknown, signals: TurnSignals) {
  if (signals.shutdown) {
    return new NativeSessionError('agent_worker_interrupted')
  }
  if (signals.expired) {
    return new NativeSessionError('agent_timeout')
  }
  if (signals.stopped) {
    // A turn whose state can't be read may have been cancelled; the cause says it wasn't seen.
    const { unreadable } = signals
    return new NativeSessionError('agent_cancelled', unreadable && { cause: unreadable.error })
  }
  return error
}

/** How the turn whose driver threw `error` ended. */
export function classifyTurnEnd(error: unknown, signals: TurnSignals): TurnEnd {
  if (error instanceof ResearchReapPendingError) {
    const pending = new NativeSessionError('agent_reap_pending', { cause: error.interruption })
    return { kind: 'reapPending', failure: { error: pending } }
  }
  if (error instanceof SessionCapacityUnavailable && !signals.stopped) {
    return { kind: 'unstarted', next: 'queued' }
  }
  const next = stateAfter(error, signals)
  const ownFailure = next === 'interrupted' && !signals.stopped && !(error instanceof VmWorkerLost)
  const crash = ownFailure ? { crashed: true as const } : {}
  if (!signals.stopped && failureCauseCode(error) === 'agent_admission_timeout') {
    // By its own code, whatever wrapped it.
    const timeout = new NativeSessionError('agent_admission_timeout')
    return { kind: 'startupTimeout', next, failure: { error: timeout }, ...crash }
  }
  return { kind: 'ran', next, failure: { error: failureOf(error, signals) }, ...crash }
}

/**
 * The crashed turns in a row once a turn that ended so settles. One that lost its worker,
 * stopped with it or was cancelled says nothing of whether the session would crash again, so it leaves the count.
 */
export function crashedTurnsAfter(end: SettlingTurnEnd, crashedTurns: number) {
  if (end.kind !== 'unstarted' && end.crashed) {
    return crashedTurns + 1
  }
  return end.next === 'interrupted' ? crashedTurns : 0
}

/** The way a turn that ended so settles, given what the transaction read. */
export function settlementPath(end: SettlingTurnEnd, facts: SettlementFacts): SettlementPath {
  if (facts.stale) {
    return { kind: 'stale' }
  }
  // An attempt cancelled since the driver gave up settles as a cancellation, not a requeue.
  if (end.kind === 'unstarted' && facts.live) {
    return { kind: 'requeueUnstarted' }
  }
  if (end.kind === 'startupTimeout' && facts.live && facts.startupTimeouts < MAX_STARTUP_RETRIES) {
    return { kind: 'requeueStartupTimeout', startupTimeouts: facts.startupTimeouts + 1 }
  }
  return { kind: 'settled', cancelledStartup: end.kind === 'startupTimeout' && !facts.live }
}

/** What each path keeps of its turn: the failure diagnostic, and the raw output record. */
export function turnRetention(path: RetentionPath): { failure: boolean; rawOutput: boolean } {
  switch (path.kind) {
    case 'stale':
    case 'requeueUnstarted':
      return { failure: false, rawOutput: false }
    case 'requeueStartupTimeout':
      return { failure: false, rawOutput: true }
    case 'settled':
      return { failure: !path.cancelledStartup, rawOutput: true }
    case 'reapPending':
    case 'interrupted':
      return { failure: true, rawOutput: false }
  }
}

/**
 * Stores the turn's diagnostic when its path keeps one, in a savepoint of the caller's
 * transaction, so a refused insert loses only the diagnostic. Returns whether it was stored.
 */
export async function retainTurn(
  client: PoolClient,
  path: RetentionPath,
  diagnostic: SessionFailureDto | undefined,
) {
  if (!diagnostic || !turnRetention(path).failure) {
    return false
  }
  return retainSessionFailure(client, diagnostic)
}
