import type { FastifyBaseLogger } from 'fastify'

import type { EventCode } from './catalogue.ts'
import type { EventLog } from './log.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Fastify's levels as our events: `trace` is `debug` and `fatal` is `error`. */
const EVENTS = {
  trace: 'framework_debug',
  debug: 'framework_debug',
  info: 'framework_info',
  warn: 'framework_warn',
  error: 'framework_error',
  fatal: 'framework_error',
} as const satisfies Record<string, EventCode>

/** What one Fastify log call passed: its message and, when it passed one, its error. */
function parsed(args: unknown[]) {
  const [first, second] = args
  if (typeof first === 'string') {
    return { message: first, error: undefined }
  }
  if (first instanceof Error) {
    return { message: typeof second === 'string' ? second : first.message, error: first }
  }
  if (first !== null && typeof first === 'object') {
    const fields = first as { err?: unknown; error?: unknown; msg?: unknown }
    const error = fields.err ?? fields.error
    if (typeof second === 'string') {
      return { message: second, error }
    }
    return { message: typeof fields.msg === 'string' ? fields.msg : undefined, error }
  }
  return { message: undefined, error: undefined }
}

/**
 * Fastify's logger as our events. Fastify wraps any logger with its own request and error
 * serializers through `child({}, { serializers })`; this adapter ignores those options, so no
 * serializer runs and no request headers reach a record. `req` and `res` objects are dropped.
 */
export function fastifyLogger(log: EventLog, requestId?: string): FastifyBaseLogger {
  const emit =
    (level: keyof typeof EVENTS) =>
    (...args: unknown[]) => {
      const { message, error } = parsed(args)
      log.write(EVENTS[level], {
        ...(message !== undefined ? { message } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(requestId !== undefined ? { request_id: requestId } : {}),
      })
    }

  const adapter = {
    level: 'debug',
    trace: emit('trace'),
    debug: emit('debug'),
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
    fatal: emit('fatal'),
    silent: () => undefined,
    child(bindings: Record<string, unknown>) {
      const reqId = bindings.reqId
      const id = typeof reqId === 'string' && UUID.test(reqId) ? reqId : requestId
      return fastifyLogger(log, id)
    },
  }
  return adapter as unknown as FastifyBaseLogger
}
