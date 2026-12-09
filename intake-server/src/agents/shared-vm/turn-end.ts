// What a VM turn's end carries across each hop: the tool worker's frame to its supervisor, the
// guest's final frame to the coordinator, and the probe answer. Each envelope keeps its own key
// and its own rules for which fields it sends and keeps, so older peers read every frame as before.
import {
  failureCauseCode,
  NativeSessionError,
  retainedCause,
  retainedProviderError,
  type ProviderErrorDto,
} from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import { refusalOutcome, TURN_OUTCOMES, type TurnOutcome } from './journal.ts'

/** One turn's end, as a fact independent of any envelope. */
export interface TurnEnd {
  outcome: TurnOutcome
  /** The provider's own error kind, reduced to the fixed lists. */
  providerError?: ProviderErrorDto
  /**
   * The specific failure code behind a more general outcome, such as `agent_memory_exhausted`
   * behind `agent_turn_failed`. A sender sends any typed code; a reader keeps a registered one.
   */
  cause?: string
}

type Provider = 'claude' | 'codex' | null | undefined

export type TurnEndHop = 'worker' | 'final' | 'probe'

export interface FieldDrop {
  hop: TurnEndHop
  field: 'provider_error' | 'cause'
  /**
   * `not_accepted`: the envelope carries no such field for this outcome; `no_provider`: the route
   * has no provider to check a provider error against; `not_an_object`: the provider error isn't
   * an object; `unregistered`: the cause isn't a registered code.
   */
  reason: 'not_accepted' | 'no_provider' | 'not_an_object' | 'unregistered'
}

type DropReport = (drop: FieldDrop) => void

/** Logs a dropped field as a fixed event. The field's value is never logged. */
function logDrop(drop: FieldDrop) {
  process.stderr.write(JSON.stringify({ event: 'turn_end_field_dropped', ...drop }) + '\n')
}

/**
 * The turn end a thrown error stands for. A pending reap is not an end; callers let it escape
 * before mapping.
 */
export function turnEndOf(error: unknown): TurnEnd {
  return endOf(error, (failure) => failure.code === 'agent_login_required')
}

/** `turnEndOf`, with the test that makes a failure a login failure. */
function endOf(error: unknown, isLogin: (failure: NativeSessionError) => boolean): TurnEnd {
  if (error instanceof SessionResumeUnavailable) {
    return { outcome: 'resume_unavailable' }
  }
  const outcome = failureOutcome(error, isLogin)
  const providerError = error instanceof NativeSessionError ? error.providerError : undefined
  // The specific code the outcome would otherwise hide; an untyped error is agent_unknown.
  const cause = failureCauseCode(error)
  return {
    outcome,
    ...(providerError ? { providerError } : {}),
    ...(cause !== outcome ? { cause } : {}),
  }
}

function failureOutcome(
  error: unknown,
  isLogin: (failure: NativeSessionError) => boolean,
): TurnOutcome {
  if (!(error instanceof NativeSessionError)) {
    return 'agent_turn_failed'
  }
  // A tool-policy refusal keeps its code, so the operator sees why the turn stopped.
  const refusal = refusalOutcome(error.code)
  if (refusal) {
    return refusal
  }
  return isLogin(error) ? 'agent_login_required' : 'agent_turn_failed'
}

/** The error a turn end stands for, or undefined for a turn that is done. */
export function turnEndError(end: TurnEnd) {
  if (end.outcome === 'done') {
    return undefined
  }
  if (end.outcome === 'resume_unavailable') {
    return new SessionResumeUnavailable()
  }
  return new NativeSessionError(end.outcome, {
    ...(end.providerError ? { providerError: end.providerError } : {}),
    ...(end.cause ? { cause: new NativeSessionError(end.cause) } : {}),
  })
}

/**
 * The fields a sender writes: a provider error on a failed turn or login, and a cause that differs
 * from the outcome. The guest has never sent an empty cause; the tool worker has.
 */
function sentFields(end: TurnEnd, sendsEmptyCause: boolean) {
  const carriesProviderError =
    end.providerError &&
    (end.outcome === 'agent_turn_failed' || end.outcome === 'agent_login_required')
  const present = sendsEmptyCause ? end.cause !== undefined : Boolean(end.cause)
  const carriesCause = present && end.cause !== end.outcome
  return {
    ...(carriesProviderError ? { provider_error: end.providerError } : {}),
    ...(carriesCause ? { cause: end.cause } : {}),
  }
}

/**
 * Keeps the provider error and cause a frame carries when its envelope accepts them for the
 * outcome, and reports every present field it drops.
 */
function receivedFields(
  frame: Record<string, unknown>,
  hop: TurnEndHop,
  accepted: boolean,
  provider: Provider,
  report: DropReport,
): Pick<TurnEnd, 'providerError' | 'cause'> {
  const fields: Pick<TurnEnd, 'providerError' | 'cause'> = {}
  if (frame.provider_error !== undefined) {
    const providerError = accepted
      ? retainedProviderError(provider, frame.provider_error)
      : undefined
    if (providerError) {
      fields.providerError = providerError
    } else {
      report({ hop, field: 'provider_error', reason: providerErrorDrop(accepted, provider) })
    }
  }
  if (frame.cause !== undefined) {
    const cause = accepted ? retainedCause(frame.cause) : undefined
    if (cause) {
      fields.cause = cause.code
    } else {
      report({ hop, field: 'cause', reason: accepted ? 'unregistered' : 'not_accepted' })
    }
  }
  return fields
}

function providerErrorDrop(accepted: boolean, provider: Provider): FieldDrop['reason'] {
  if (!accepted) {
    return 'not_accepted'
  }
  return provider ? 'not_an_object' : 'no_provider'
}

/** A value naming one of the outcomes a turn can end with, or undefined. */
function turnOutcome(value: unknown) {
  return TURN_OUTCOMES.find((outcome) => outcome === value)
}

/** The tool worker's frame for its turn's end, read by its supervisor with `readWorkerFrame`. */
export function workerFrame(end: TurnEnd) {
  return { outcome: end.outcome, ...sentFields(end, true) }
}

/**
 * The tool worker's frame for a failed turn. Unlike `turnEndOf`, it takes a failure whose message
 * is `agent_login_required` as a login, as the worker always has.
 */
export function workerFailure(error: unknown) {
  return workerFrame(endOf(error, (failure) => failure.message === 'agent_login_required'))
}

/**
 * The turn end a tool worker's frame stands for, or undefined for any other frame. Only a failed
 * turn or login keeps a provider error and cause.
 */
export function readWorkerFrame(
  frame: Record<string, unknown>,
  provider: Provider,
  report: DropReport = logDrop,
): TurnEnd | undefined {
  const outcome = turnOutcome(frame.outcome)
  if (!outcome) {
    return undefined
  }
  const accepted = outcome === 'agent_turn_failed' || outcome === 'agent_login_required'
  return { outcome, ...receivedFields(frame, 'worker', accepted, provider, report) }
}

/** The guest's last frame for a turn, read by the coordinator with `readFinalFrame`. */
export function finalFrame(end: TurnEnd) {
  if (end.outcome === 'done') {
    return { done: true }
  }
  return { failure: end.outcome, ...sentFields(end, false) }
}

/**
 * The turn end a guest's frame stands for, or undefined for any other frame. Every failure
 * outcome but an unavailable resume keeps a provider error and cause, refusals included.
 */
export function readFinalFrame(
  frame: Record<string, unknown>,
  provider: Provider,
  report: DropReport = logDrop,
): TurnEnd | undefined {
  const failure = turnOutcome(frame.failure)
  if (failure && failure !== 'done') {
    const accepted = failure !== 'resume_unavailable'
    return { outcome: failure, ...receivedFields(frame, 'final', accepted, provider, report) }
  }
  if (frame.done === true) {
    return { outcome: 'done', ...receivedFields(frame, 'final', false, provider, report) }
  }
  return undefined
}

/** The guest's answer to a probe of a turn its journal recorded. */
export function probeAnswer(outcome: TurnOutcome) {
  return { terminalOutcome: outcome }
}

/** The turn end a probe answer stands for, which is its outcome alone, or undefined. */
export function readProbeAnswer(
  answer: Record<string, unknown>,
  report: DropReport = logDrop,
): TurnEnd | undefined {
  const outcome = turnOutcome(answer.terminalOutcome)
  if (!outcome) {
    return undefined
  }
  return { outcome, ...receivedFields(answer, 'probe', false, undefined, report) }
}
