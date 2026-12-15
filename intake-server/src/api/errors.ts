import type { FastifyReply, FastifyRequest } from 'fastify'

import { CaptureError } from '#/capture/model.ts'
import { wrapForeign } from '#/errors/foreign.ts'
import type { IntakeError } from '#/errors/intake-error.ts'
import { ProcessingError } from '#/processing/model.ts'

/** Read models publish a known domain error and leave every other failure to the server handler. */
export function readModelError(
  message: string,
  wrap?: (cause: unknown, request: FastifyRequest) => IntakeError,
) {
  return (error: unknown, request: FastifyRequest, reply: FastifyReply) => {
    if (!(error instanceof CaptureError) && !(error instanceof ProcessingError)) {
      throw wrap ? wrapForeign(error, (cause) => wrap(cause, request)) : error
    }
    reply.code(error.statusCode).send({
      code: error.code,
      message,
      recovery: 'none',
      correlation_id: request.id,
    })
  }
}
