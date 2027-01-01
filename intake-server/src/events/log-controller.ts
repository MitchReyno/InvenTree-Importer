import { randomUUID } from 'node:crypto'
import { LogController, type FastifyBaseLogger } from 'fastify'
import { log } from './log.ts'

/**
 * Fastify's own request log lines, switched off: the request recorder classifies each request that
 * reaches `onRequest` once, written subject to its level, and the error handler writes
 * `request_failed` for each attempted 500. Every method writes nothing, including
 * `serviceUnavailable`, so nothing competes with them.
 */
export class SilentLogController extends LogController {
  override incomingRequest() {}

  override requestCompleted() {}

  override defaultErrorLog() {}

  // TODO(#707): a stream error after headers is dropped here; forward non-routine ones.
  override streamError() {}

  override routeNotFound() {}

  override writeHeadError() {}

  override serializerError() {}

  override serviceUnavailable() {}
}

/**
 * The options a server logs with: the process's logger, Fastify's own request lines switched off,
 * and a random ID for each request, bound to its logger as `request_id`. The ID is random so a
 * `correlation_id` names one request across restarts; a client's ID is ignored.
 */
export function requestLogging() {
  // Typed as Fastify's logger, so an app's type does not depend on which logger it was given.
  const loggerInstance: FastifyBaseLogger = log
  return {
    loggerInstance,
    logController: new SilentLogController({ requestIdLogLabel: 'request_id' }),
    genReqId: () => randomUUID(),
  }
}
