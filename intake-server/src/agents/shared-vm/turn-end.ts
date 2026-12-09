// What a VM turn's end carries across each hop: the tool worker's frame to its supervisor, the
// guest's final frame to the coordinator, the guest journal's detail record and the probe answer.
// Each envelope keeps its own key and its own rules for which fields it sends and keeps, so older
// peers read every frame as before.
import {
  failureCauseCode,
  NativeSessionError,
  retainedCause,
  retainedProviderError,
  type ProviderErrorDto,
} from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'

/** Tool-policy refusals keep their own codes through the bridge, so the operator sees why. */
export const REFUSAL_OUTCOMES = ['agent_tool_refused', 'agent_policy_refused'] as const

export const TURN_OUTCOMES = [
  'done',
  'agent_login_required',
  'agent_turn_failed',
  'resume_unavailable',
  ...REFUSAL_OUTCOMES,
] as const

export type TurnOutcome = (typeof TURN_OUTCOMES)[number]

/** A refusal code the bridge carries as itself, or undefined for any other value. */
export function refusalOutcome(value: unknown): (typeof REFUSAL_OUTCOMES)[number] | undefined {
  return REFUSAL_OUTCOMES.find((outcome) => outcome === value)
}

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

/** The provider of the route a turn ran on, which a received provider error is checked against. */
export type Provider = 'claude' | 'codex' | null | undefined

export type TurnEndHop = 'worker' | 'final' | 'probe' | 'journal'

export interface FieldDrop {
  hop: TurnEndHop
  /** `detail`: the journal's whole detail record, which the guest wrote beside the entry. */
  field: 'provider_error' | 'cause' | 'detail'
  /**
   * `not_accepted`: the envelope carries no such field for this outcome; `no_provider`: the route
   * has no provider to check a provider error against; `not_an_object`: the provider error isn't
   * an object; `unregistered`: the cause isn't a registered code. For a detail record:
   * `oversized`, `malformed`, `other_command` (its digest is another command's) or `unreadable`.
   */
  reason:
    | 'not_accepted'
    | 'no_provider'
    | 'not_an_object'
    | 'unregistered'
    | 'oversized'
    | 'malformed'
    | 'other_command'
    | 'unreadable'
}

export type DropReport = (drop: FieldDrop) => void

/** Logs a dropped field as a fixed event. The field's value is never logged. */
export function logDrop(drop: FieldDrop) {
  process.stderr.write(JSON.stringify({ event: 'turn_end_field_dropped', ...drop }) + '\n')
}

/**
 * The turn end a thrown error stands for. A pending reap is not an end; callers let it escape
 * before mapping.
 */
export function turnEndOf(error: unknown): TurnEnd {
  if (error instanceof SessionResumeUnavailable) {
    return { outcome: 'resume_unavailable' }
  }
  return withDetail(guestOutcome(error), error)
}

function guestOutcome(error: unknown): TurnOutcome {
  if (!(error instanceof NativeSessionError)) {
    return 'agent_turn_failed'
  }
  if (error.code === 'agent_login_required') {
    return 'agent_login_required'
  }
  // A tool-policy refusal keeps its code, so the operator sees why the turn stopped.
  return refusalOutcome(error.code) ?? 'agent_turn_failed'
}

/**
 * The tool worker's turn end for a failed turn. It decides the outcome in its own order: an
 * unavailable resume, then a login by the error's message, then a refusal by its code; and an
 * unavailable resume keeps any detail its error carries.
 */
function workerEnd(error: unknown): TurnEnd {
  let outcome: TurnOutcome =
    error instanceof SessionResumeUnavailable ? 'resume_unavailable' : 'agent_turn_failed'
  if (error instanceof NativeSessionError && error.message === 'agent_login_required') {
    outcome = 'agent_login_required'
  }
  outcome = (error instanceof NativeSessionError && refusalOutcome(error.code)) || outcome
  return withDetail(outcome, error)
}

/** An outcome with the error's provider error and, when it differs, its specific code. */
function withDetail(outcome: TurnOutcome, error: unknown): TurnEnd {
  const providerError = error instanceof NativeSessionError ? error.providerError : undefined
  // The specific code the outcome would otherwise hide; an untyped error is agent_unknown.
  const cause = failureCauseCode(error)
  return {
    outcome,
    ...(providerError ? { providerError } : {}),
    ...(cause !== outcome ? { cause } : {}),
  }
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

/**
 * Whether the guest's envelopes (the final frame, the probe answer and the journal's detail
 * record) carry a provider error and cause for the outcome: every failure but an unavailable
 * resume, refusals included.
 */
function guestCarriesDetail(outcome: TurnOutcome) {
  return outcome !== 'done' && outcome !== 'resume_unavailable'
}

/** A value naming one of the outcomes a turn can end with, or undefined. */
function turnOutcome(value: unknown) {
  return TURN_OUTCOMES.find((outcome) => outcome === value)
}

/** The tool worker's frame for its turn's end, read by its supervisor with `readWorkerFrame`. */
export function workerFrame(end: TurnEnd) {
  return { outcome: end.outcome, ...sentFields(end, true) }
}

/** The tool worker's frame for a failed turn. */
export function workerFailure(error: unknown) {
  return workerFrame(workerEnd(error))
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
    const accepted = guestCarriesDetail(failure)
    return { outcome: failure, ...receivedFields(frame, 'final', accepted, provider, report) }
  }
  if (frame.done === true) {
    return { outcome: 'done', ...receivedFields(frame, 'final', false, provider, report) }
  }
  return undefined
}

/**
 * The fields the guest journals beside a turn's outcome, the final frame's, or undefined when the
 * end has none. The outcome itself is in the journal file.
 */
export function journalDetail(end: TurnEnd) {
  if (end.outcome === 'done') {
    return undefined
  }
  const fields = sentFields(end, false)
  return Object.keys(fields).length > 0 ? fields : undefined
}

/** The turn end a journal entry's outcome and its detail record's fields stand for. */
export function readJournalDetail(
  outcome: TurnOutcome,
  fields: Record<string, unknown>,
  provider: Provider,
  report: DropReport = logDrop,
): TurnEnd {
  const accepted = guestCarriesDetail(outcome)
  return { outcome, ...receivedFields(fields, 'journal', accepted, provider, report) }
}

/** The guest's answer to a probe of a turn its journal recorded, with the final frame's fields. */
export function probeAnswer(end: TurnEnd) {
  const fields = end.outcome === 'done' ? {} : sentFields(end, false)
  return { terminalOutcome: end.outcome, ...fields }
}

/**
 * The turn end a probe answer stands for, or undefined. It keeps a provider error and cause as
 * the final frame does; an older guest's answer has the outcome alone.
 */
export function readProbeAnswer(
  answer: Record<string, unknown>,
  provider: Provider,
  report: DropReport = logDrop,
): TurnEnd | undefined {
  const outcome = turnOutcome(answer.terminalOutcome)
  if (!outcome) {
    return undefined
  }
  const accepted = guestCarriesDetail(outcome)
  return { outcome, ...receivedFields(answer, 'probe', accepted, provider, report) }
}
