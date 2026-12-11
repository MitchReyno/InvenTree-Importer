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
/** What each route's `:id` names, by the path segment before it. */
const ID_NAMES: Readonly<Record<string, string>> = {
  batches: 'batch_id',
  preparations: 'preparation_id',
  'preparation-issue-pages': 'preparation_issue_page_id',
  runs: 'run_id',
}

/**
 * The route's `:id`, named for the entity it identifies; none for a route whose `:id` names
 * something not listed, so a record never calls one entity's ID another's.
 */
export function routeIdContext(request: {
  params: unknown
  routeOptions: { url?: string | undefined }
}) {
  const id = (request.params as { id?: unknown } | null)?.id
  const entity = request.routeOptions.url?.match(/^\/api\/v1\/([a-z-]+)\/:id(?:\/|$)/)?.[1]
  const name = entity === undefined ? undefined : ID_NAMES[entity]
  return typeof id === 'string' && name ? { [name]: id } : undefined
}
