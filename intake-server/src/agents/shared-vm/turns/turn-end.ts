// What a VM turn's end carries across each hop: the tool worker's frame to its supervisor, the
// guest's final frame to the coordinator, and the probe answer. Each envelope keeps its own key
// and its own rules for which fields it sends and keeps, so older peers read every frame as before.
import {
  failureCauseCode,
  NativeSessionError,
  retainedCause,
  retainedProviderError,
  retainedRefusedTool,
  type ProviderErrorDto,
  type RefusedToolDto,
} from '#/agents/failures/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import { refusalOutcome, TURN_OUTCOMES, type TurnOutcome } from '#/agents/shared-vm/journal.ts'
import { log } from '#/events/log.ts'

/** One turn's end, as a fact independent of any envelope. */
export interface TurnEnd {
  outcome: TurnOutcome
  /** The provider's own error kind, reduced to the fixed lists. */
  providerError?: ProviderErrorDto
  /** What a tool refusal refused, reduced to the fixed lists. */
  refusedTool?: RefusedToolDto
  /**
   * The specific failure code behind a more general outcome, such as `agent_memory_exhausted`
   * behind `agent_turn_failed`. A sender sends any typed code; a reader keeps a registered one.
   */
  cause?: string
}

type Provider = 'claude' | 'codex' | null | undefined

export type TurnEndHop = 'worker' | 'final' | 'probe' | 'journal'

export interface FieldDrop {
  hop: TurnEndHop
  field: 'provider_error' | 'refused_tool' | 'cause'
  /**
   * `not_accepted`: the envelope carries no such field for this outcome; `no_provider`: the route
   * has no provider to check a provider error against; `not_an_object`: the provider error isn't
   * an object; `not_readable`: the refused tool isn't one of a Codex route's; `unregistered`: the
   * cause isn't a registered code.
   */
  reason: 'not_accepted' | 'no_provider' | 'not_an_object' | 'not_readable' | 'unregistered'
}

type DropReport = (drop: FieldDrop) => void

/** Logs each dropped field to `log` as a fixed event. The field's value is never logged. */
export function dropReporter(): DropReport {
  return (drop) => log.warn({ event: 'turn_end_field_dropped', ...drop })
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

/** An outcome with the error's provider error, its refused tool and, when it differs, its code. */
function withDetail(outcome: TurnOutcome, error: unknown): TurnEnd {
  const typed = error instanceof NativeSessionError ? error : undefined
  // The specific code the outcome would otherwise hide; an untyped error is agent_unknown.
  const cause = failureCauseCode(error)
  return {
    outcome,
    ...(typed?.providerError ? { providerError: typed.providerError } : {}),
    ...(typed?.refusedTool ? { refusedTool: typed.refusedTool } : {}),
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
    ...(end.refusedTool ? { refusedTool: end.refusedTool } : {}),
    ...(end.cause ? { cause: new NativeSessionError(end.cause) } : {}),
  })
}

/**
 * The fields a sender writes: a provider error on a failed turn or login, a refused tool on a tool
 * refusal, and a cause that differs from the outcome. The guest has never sent an empty cause; the
 * tool worker has.
 */
function sentFields(end: TurnEnd, sendsEmptyCause: boolean) {
  const carriesProviderError =
    end.providerError &&
    (end.outcome === 'agent_turn_failed' || end.outcome === 'agent_login_required')
  const carriesRefusedTool = end.refusedTool && end.outcome === 'agent_tool_refused'
  const present = sendsEmptyCause ? end.cause !== undefined : Boolean(end.cause)
  const carriesCause = present && end.cause !== end.outcome
  return {
    ...(carriesProviderError ? { provider_error: end.providerError } : {}),
    ...(carriesRefusedTool ? { refused_tool: end.refusedTool } : {}),
    ...(carriesCause ? { cause: end.cause } : {}),
  }
}

/**
 * Keeps the provider error and cause a frame carries when its envelope accepts them for the
 * outcome, and the refused tool of a tool refusal, and reports every present field it drops.
 */
function receivedFields(
  frame: Record<string, unknown>,
  hop: TurnEndHop,
  outcome: TurnOutcome,
  accepted: boolean,
  provider: Provider,
  report: DropReport,
): Omit<TurnEnd, 'outcome'> {
  const fields: Omit<TurnEnd, 'outcome'> = {}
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
  if (frame.refused_tool !== undefined) {
    const carried = outcome === 'agent_tool_refused'
    const refusedTool = carried ? retainedRefusedTool(provider, frame.refused_tool) : undefined
    if (refusedTool) {
      fields.refusedTool = refusedTool
    } else {
      report({ hop, field: 'refused_tool', reason: carried ? 'not_readable' : 'not_accepted' })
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

/** The tool worker's frame for a failed turn. */
export function workerFailure(error: unknown) {
  return workerFrame(workerEnd(error))
}

/**
 * The turn end a tool worker's frame stands for, or undefined for any other frame. Only a failed
 * turn or login keeps a provider error and cause, and only a tool refusal its refused tool.
 */
export function readWorkerFrame(
  frame: Record<string, unknown>,
  provider: Provider,
  report: DropReport,
): TurnEnd | undefined {
  const outcome = turnOutcome(frame.outcome)
  if (!outcome) {
    return undefined
  }
  const accepted = outcome === 'agent_turn_failed' || outcome === 'agent_login_required'
  return { outcome, ...receivedFields(frame, 'worker', outcome, accepted, provider, report) }
}

/**
 * The guest's last frame for a turn, read by the coordinator with `readFinalFrame`. The journal's
 * detail record keeps the same frame.
 */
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
  report: DropReport,
  hop: 'final' | 'journal' = 'final',
): TurnEnd | undefined {
  const failure = turnOutcome(frame.failure)
  if (failure && failure !== 'done') {
    const accepted = failure !== 'resume_unavailable'
    return {
      outcome: failure,
      ...receivedFields(frame, hop, failure, accepted, provider, report),
    }
  }
  if (frame.done === true) {
    return { outcome: 'done', ...receivedFields(frame, hop, 'done', false, provider, report) }
  }
  return undefined
}

/** The guest's answer to a probe of a turn its journal recorded. */
export function probeAnswer(end: TurnEnd) {
  return { terminalOutcome: end.outcome, ...sentFields(end, false) }
}

/** The turn end a probe answer stands for, keeping what the final frame would, or undefined. */
export function readProbeAnswer(
  answer: Record<string, unknown>,
  provider: Provider,
  report: DropReport,
): TurnEnd | undefined {
  const outcome = turnOutcome(answer.terminalOutcome)
  if (!outcome) {
    return undefined
  }
  const accepted = outcome !== 'done' && outcome !== 'resume_unavailable'
  return { outcome, ...receivedFields(answer, 'probe', outcome, accepted, provider, report) }
}
