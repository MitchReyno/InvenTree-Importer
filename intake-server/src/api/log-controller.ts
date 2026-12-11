import { LogController } from 'fastify'

/**
 * Fastify's own request log lines, switched off: the request recorder decides the one terminal
 * record each request gets, and the error handler writes `request_failed`. Every method writes nothing,
 * including `serviceUnavailable`, so nothing competes with them.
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
