import { once } from 'node:events'
import { connect, createServer } from 'node:net'

import { guestProvider } from './lane-binding.ts'

/** Bind the API-only listener to the same loopback endpoint Node fetch uses.
 * Account CLI processes retain their separate subscription socket. */
export async function startManagementProxy(
  env: NodeJS.ProcessEnv,
  egressRoot = '/run/management-egress',
) {
  if (
    env.NODE_USE_ENV_PROXY !== '1' ||
    !env.HTTPS_PROXY ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(env.HTTPS_PROXY)
  ) {
    throw new Error('invalid_management_proxy')
  }
  const port = Number(new URL(env.HTTPS_PROXY).port)
  if (!port || port === 14316) {
    throw new Error('invalid_management_proxy')
  }
  return providerProxy('codex', { port, egressRoot })
}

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
