import { once } from 'node:events'
import { createServer, request as ask, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A write whose first reply is lost: InvenTree gets it and answers, and the app never hears. */
export interface LostWrite {
  name: string
  path: RegExp
}

export interface Relay {
  port: number
  /** What InvenTree answered to each write whose reply was lost, in order. */
  lost: { name: string; status: number }[]
  close(): Promise<void>
}

/** Passes every request on to `upstream` as it came, and loses the first reply to each write. */
export async function relay(
  port: number,
  upstream: string,
  writes: readonly LostWrite[],
): Promise<Relay> {
  const lost: Relay['lost'] = []
  const left = new Set(writes)

  const losing = ({ method, url }: IncomingMessage) => {
    const path = url!.split('?')[0]!
    const found = method === 'POST' ? [...left].find((write) => write.path.test(path)) : undefined
    if (found) {
      left.delete(found)
    }
    return found
  }

  const answer = (reply: IncomingMessage, response: ServerResponse, write?: LostWrite) => {
    // A reply cut short.
    reply.once('error', () => response.destroy())
    if (!write) {
      response.writeHead(reply.statusCode!, reply.headers)
      reply.pipe(response)
      return
    }
    // Read whole, so InvenTree is done with the request before the app loses the connection.
    reply.resume()
    reply.once('end', () => {
      lost.push({ name: write.name, status: reply.statusCode! })
      response.destroy()
    })
  }

  const server = createServer((request, response) => {
    const write = losing(request)
    const { method, headers } = request
    const passed = ask(new URL(request.url!, upstream), { method, headers }, (reply) =>
      answer(reply, response, write),
    )
    passed.once('error', () => response.destroy())
    request.pipe(passed)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: (server.address() as AddressInfo).port,
    lost,
    async close() {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
  }
}
