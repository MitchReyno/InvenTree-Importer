import { IntakeError } from '#/errors/intake-error.ts'

/** A child or VM turn whose end could not be confirmed, so the capacity it holds is not released. */
export class ResearchReapPendingError extends IntakeError {
  readonly code = 'research_reap_unconfirmed'

  constructor(options?: ErrorOptions) {
    super('research_reap_unconfirmed', options)
    this.name = 'ResearchReapPendingError'
  }
}
