import { once } from 'node:events'
import { createServer } from 'node:net'

/** A loopback port free at the time of asking. */
export async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('manual_port_unavailable')
  }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return address.port
}
