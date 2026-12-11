import { IntakeError } from './intake-error.ts'

/**
 * What a module's routes rethrow for an error that is not ours: the module's own error, with the
 * original as its cause. Our errors, and a client error Fastify answers itself (any 4xx
 * `statusCode`), pass through unchanged, so the root handler still answers them.
 */
export function wrapForeign(error: unknown, wrap: (cause: unknown) => IntakeError): unknown {
  if (error instanceof IntakeError) {
    return error
  }
  const status = (error as { statusCode?: unknown } | null)?.statusCode
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return error
  }
  return wrap(error)
}

/** The `batch_id` a route's `:id` names, as context for a wrapped error. */
export function batchContext(params: unknown) {
  const id = (params as { id?: unknown } | null)?.id
  return typeof id === 'string' ? { batch_id: id } : undefined
}
