import type { AgentPageProblem, FieldQuestionDto } from '@invimport/contracts'
import { IntakeError, type IntakeErrorOptions } from './intake-error.ts'

/** What an answer may carry beside its code, by the refusal's kind; `ErrorDto` publishes each. */
export interface RefusalDetails {
  readonly fields?: readonly string[] | undefined
  readonly questions?: readonly FieldQuestionDto[] | undefined
  readonly companies?: readonly { pk: string; name: string }[] | undefined
  readonly step_id?: string | undefined
  readonly problems?: readonly AgentPageProblem[] | undefined
}

export interface RefusalOptions extends IntakeErrorOptions {
  details?: RefusalDetails
}

/**
 * A request the app understood and declined, with the status and code its answer publishes. Every
 * route answers one the same way, whichever module raised it.
 */
export class Refusal extends IntakeError {
  readonly details: RefusalDetails

  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    options?: RefusalOptions,
  ) {
    super(code, options)
    this.details = options?.details ?? {}
  }
}
