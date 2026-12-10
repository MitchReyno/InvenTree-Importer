import { connect, createServer } from 'node:net'
import { once } from 'node:events'

/** Relays loopback connections on `port` to the provider's egress socket under `egressRoot`. */
export async function providerProxy(
  provider: 'claude' | 'codex',
  { port = 14316, egressRoot = '/run/egress' } = {},
) {
  const server = createServer((local) => {
    const upstream = connect(egressRoot + '/' + provider + '.sock')
    local.on('error', () => upstream.destroy())
    upstream.on('error', () => local.destroy())
    local.on('close', () => upstream.destroy())
    upstream.on('close', () => local.destroy())
    local.pipe(upstream).pipe(local)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}
