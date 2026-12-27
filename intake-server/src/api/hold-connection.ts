import type { FastifyReply, FastifyRequest } from 'fastify'

/**
 * Keeps this request's connection open for `milliseconds`, past the server's 10 s inactivity limit,
 * which would drop a request that waits on something slow. The limit is restored once the response
 * is sent.
 */
export function holdConnection(request: FastifyRequest, reply: FastifyReply, milliseconds: number) {
  const socket = request.raw.socket
  // An injected request (`app.inject`) has no connection to keep open.
  if (typeof socket.setTimeout !== 'function') {
    return
  }
  const usual = socket.timeout ?? 0
  socket.setTimeout(milliseconds)
  reply.raw.once('close', () => {
    if (!socket.destroyed) {
      socket.setTimeout(usual)
    }
  })
}
