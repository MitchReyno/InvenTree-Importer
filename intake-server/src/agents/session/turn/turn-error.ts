import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { ClaudeEndedBeforeAdmission } from '#/agents/session/claude-session-admission.ts'

/** The resumed conversation can't be continued; the session needs Start fresh. */
export class SessionResumeUnavailable extends NativeSessionError {
  constructor() {
    super('resume_unavailable')
  }
}

/**
 * Whether a turn's error shows the Claude CLI stopped before init. A resumed CLI that has no
 * transcript stops there: CLI 2.1.319 sends a result frame during admission and exits, so the
 * turn sees that frame, the exit or, when the exit beats a write, its closed input.
 */
export function cliEndedBeforeInit(error: unknown) {
  if (error instanceof ClaudeEndedBeforeAdmission) {
    return true
  }
  const code = error instanceof NativeSessionError ? error.code : undefined
  return code === 'agent_process_failed' || code === 'agent_input_closed'
}

/**
 * Who decided a turn's failure: the CLI's output (`provider`), the CLI process (`child`), an error
 * the body threw that nothing recorded first (`body`), or the operator-item delivery (`delivery`).
 */
export type TurnFailureSource = 'provider' | 'child' | 'body' | 'delivery'

export interface RecordedFailure {
  source: TurnFailureSource
  error: unknown
}

/**
 * A session turn's first failure, kept when it happens, and the facts beside it. Only the first
 * `record` counts. The facts never compete for the latch: a provisional success, a delivery that
 * failed after it, and a delivery write the CLI refused.
 */
export class TurnEnding {
  private recorded: RecordedFailure | undefined
  private success = false
  private late = false
  private refused = false

  /** The first failure recorded, if any. */
  get first(): RecordedFailure | undefined {
    return this.recorded
  }

  /** The body read a successful result; a failure recorded after it still counts. */
  get succeeded() {
    return this.success
  }

  /** A delivery failed after the success; it never ends the turn. */
  get lateDelivery() {
    return this.late
  }

  /** The delivery's write to the CLI was refused, whoever saw the refusal first. */
  get refusedWrite() {
    return this.refused
  }

  record(source: TurnFailureSource, error: unknown) {
    if (this.recorded === undefined) {
      this.recorded = { source, error }
    }
  }

  succeed() {
    this.success = true
  }

  noteLateDelivery() {
    this.late = true
  }

  noteRefusedWrite() {
    this.refused = true
  }
}

/**
 * What the delivery loop does with its failure. After a success it is only `lateDelivery`, and the
 * child isn't looked at. Before one, the child's failure is read now, once the poll or write has
 * settled, so a failure the child recorded while it was in flight wins over the delivery's. Either
 * way the turn is then aborted, so the child is reaped first.
 */
export function deliveryFailureHandler(
  ending: TurnEnding,
  child: { readonly failure: NativeSessionError | undefined },
  abort: () => void,
) {
  return (error: unknown) => {
    if (ending.succeeded) {
      ending.noteLateDelivery()
      return
    }
    const childFailure = child.failure
    if (childFailure) {
      ending.record('child', childFailure)
    } else {
      ending.record('delivery', error)
    }
    abort()
  }
}

/** What the adapter knows only once its child is reaped. */
export interface TurnEndFacts {
  /** A resumed turn whose CLI ended before its init (Claude; Codex maps its own in its body). */
  resumeBeforeInit: boolean
  /** The CLI's exit was the kernel's kill for memory. */
  killedForMemory: boolean
}

/** A turn's result: tagged, so any thrown value, `undefined` included, stays a failure. */
export type TurnResult = { ok: true } | { ok: false; error: unknown }

const failed = (error: unknown): TurnResult => ({ ok: false, error })

/**
 * The turn's result from what was recorded first (rows 1 to 6), then the resume and memory
 * mappings applied to a failure (rows 7 and 8). Called once, after teardown.
 */
export function turnError(ending: TurnEnding, facts: TurnEndFacts): TurnResult {
  const result = recordedResult(ending)
  if (result.ok) {
    return result
  }
  if (facts.resumeBeforeInit && !facts.killedForMemory && cliEndedBeforeInit(result.error)) {
    return failed(new SessionResumeUnavailable())
  }
  if (facts.killedForMemory && writeToDyingCli(result.error, ending.refusedWrite)) {
    return failed(new NativeSessionError('agent_memory_exhausted'))
  }
  return result
}

/** Rows 1 to 6: the first recorded failure's result, or success when only a success was read. */
function recordedResult(ending: TurnEnding): TurnResult {
  const first = ending.first
  if (first === undefined) {
    // The adapters always record what their body throws, so a body that read no success threw.
    return ending.succeeded ? { ok: true } : failed(new NativeSessionError('agent_result_missing'))
  }
  switch (first.source) {
    case 'provider':
    case 'body':
      return failed(first.error)
    case 'delivery':
      return failed(new NativeSessionError('agent_delivery_failed'))
    case 'child':
      return failed(
        refusedWriteClosedInput(first.error, ending.refusedWrite)
          ? new NativeSessionError('agent_delivery_failed')
          : first.error,
      )
  }
}

/** Row 4: the CLI's input closed by a delivery write it refused, rather than by anything else. */
function refusedWriteClosedInput(error: unknown, refusedWrite: boolean) {
  return refusedWrite && codeOf(error) === 'agent_input_closed'
}

/**
 * Row 8: a write the dying CLI refused, which the memory kill explains: its own input closing, or
 * an operator item's write it refused (not a failed inbox poll, which never reached it).
 */
function writeToDyingCli(result: unknown, refusedWrite: boolean) {
  const code = codeOf(result)
  return code === 'agent_input_closed' || (code === 'agent_delivery_failed' && refusedWrite)
}

function codeOf(error: unknown) {
  return error instanceof NativeSessionError ? error.code : undefined
}
