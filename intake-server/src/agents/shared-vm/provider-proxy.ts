import { connect, createServer } from 'node:net'
import { once } from 'node:events'
import { guestProvider } from './lane-binding.ts'

/** Both provider-running entrypoints select their socket from the keeper's flags.
 * A paired tool supervisor and a synthetic guest have no provider listener. */
export async function startGuestProvider(
  env: NodeJS.ProcessEnv,
  options?: { port?: number; egressRoot?: string },
) {
  const selected = guestProvider(env)
  const isolated = env.INTAKE_VM_TOOL_WORKER === '1'
  const proxy = selected && !isolated ? await providerProxy(selected.provider, options) : undefined
  return { selected, isolated, proxy }
}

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
