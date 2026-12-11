/** A value an error's `context` may carry into its log record. */
export type ContextValue = string | number | boolean | null

/** Fields that say which records an error was about, such as `batch_id` or `lot_id`. */
export type ErrorContext = Readonly<Record<string, ContextValue>>

export interface IntakeErrorOptions extends ErrorOptions {
  context?: ErrorContext
}

/**
 * The base of every error the intake server defines. Its `code` is a fixed snake_case name, so a
 * log record leads with what our code was doing; a library error it wraps stays as its `cause`.
 */
export abstract class IntakeError extends Error {
  abstract readonly code: string
  readonly context: ErrorContext | undefined

  constructor(message?: string, options?: IntakeErrorOptions) {
    super(message, options)
    this.context = options?.context
  }
}
