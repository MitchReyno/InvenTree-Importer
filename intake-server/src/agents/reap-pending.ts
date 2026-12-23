import { IntakeError } from '#/errors/intake-error.ts'
import type { NativeSessionError } from '#/agents/failures/failure-model.ts'

/** A child or VM turn whose end could not be confirmed, so the capacity it holds is not released. */
export class ResearchReapPendingError extends IntakeError {
  readonly code = 'research_reap_unconfirmed'

  /** What cut the turn short, as a stored failure code; absent when that has no code. */
  readonly interruption?: NativeSessionError

  /** `cause` keeps the original error for the log; `interruption` is what the session stores. */
  constructor(options?: ErrorOptions & { interruption?: NativeSessionError }) {
    super('research_reap_unconfirmed', options)
    this.name = 'ResearchReapPendingError'
    this.interruption = options?.interruption
  }
}
