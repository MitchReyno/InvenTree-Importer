import type { SessionToolErrorDto, ValidationIssue } from '@invimport/contracts'
import { IntakeError } from '#/errors/intake-error.ts'

/** A tool call refused with a typed result the agent can act on; nothing it did is kept. */
export class ToolRefusal extends IntakeError {
  /**
   * @param issues The issues to report, or a function listing them. A function runs only when
   * the refusal is answered, after the call's transaction has ended.
   */
  constructor(
    readonly code: SessionToolErrorDto,
    message: string,
    private readonly issues?: ValidationIssue[] | (() => ValidationIssue[] | undefined),
  ) {
    super(message)
  }

  listIssues(): ValidationIssue[] | undefined {
    return typeof this.issues === 'function' ? this.issues() : this.issues
  }
}

export const refuse = (code: SessionToolErrorDto, message: string): never => {
  throw new ToolRefusal(code, message)
}
