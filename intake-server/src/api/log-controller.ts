import { LogController } from 'fastify'

/**
 * Fastify's own request log lines, switched off: the request recorder writes the one record each
 * request gets, and the error handler writes `request_failed`. Every method writes nothing,
 * including `serviceUnavailable`, so nothing competes with them.
 */
export class SilentLogController extends LogController {
  override incomingRequest() {}

  override requestCompleted() {}

  override defaultErrorLog() {}

  override streamError() {}

  override routeNotFound() {}

  override writeHeadError() {}

  override serializerError() {}

  override serviceUnavailable() {}
}
