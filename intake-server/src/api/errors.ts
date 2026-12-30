import type { FastifyReply, FastifyRequest } from 'fastify'
import type { IntakeError } from '#/errors/intake-error.ts'
import { wrapForeign } from '#/errors/foreign.ts'
import { Refusal } from '#/errors/refusal.ts'

type Recovery = 'refresh' | 'wait' | 'review' | 'none'

/** How one module's page words a refusal, and what it calls a failure of its own. */
export interface RefusalAnswers {
  message: (code: string) => string
  /** What the page should do next; nothing unless the module says. */
  recovery?: (code: string) => Recovery
  /** The module's own error around one that isn't ours. */
  wrap?: (cause: unknown, request: FastifyRequest) => IntakeError
}

/**
 * A route module's error handler. It answers a refusal from any module with the refusal's own
 * status, code and details, and leaves every other failure to the server's handler.
 */
export function answerRefusals({ message, recovery = () => 'none', wrap }: RefusalAnswers) {
  return (error: unknown, request: FastifyRequest, reply: FastifyReply) => {
    if (!(error instanceof Refusal)) {
      throw wrap ? wrapForeign(error, (cause) => wrap(cause, request)) : error
    }
    reply.code(error.statusCode).send({
      code: error.code,
      message: message(error.code),
      recovery: recovery(error.code),
      correlation_id: request.id,
      ...error.details,
    })
  }
}
