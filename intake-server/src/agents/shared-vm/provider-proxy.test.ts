import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect, createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { providerProxy, startGuestProvider, startManagementProxy } from './provider-proxy.ts'

function closeAfter(t: TestHooks, server: Server) {
  testCleanup(t).after(() => new Promise<void>((resolve) => server.close(() => resolve())))
}

/** An egress root whose provider sockets answer with their name and what they were sent. */
async function egress(t: TestHooks, ...providers: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'egress-'))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  for (const provider of providers) {
    const server = createServer((socket) => {
      socket.once('data', (data) => socket.end(`${provider}:${data}`))
    })
    server.listen(join(root, `${provider}.sock`))
    await once(server, 'listening')
    closeAfter(t, server)
  }
  return root
}

/** What a client of the proxy receives before its connection closes. */
async function exchange(server: Server, text: string) {
  const { port } = server.address() as AddressInfo
  const socket = connect(port, '127.0.0.1')
  let received = ''
  socket.on('data', (data) => (received += data))
  socket.on('error', () => undefined)
  socket.write(text)
  await new Promise((resolve) => socket.once('close', resolve))
  return received
}

describe('provider-proxy', () => {
  test("a connection is relayed to its provider's socket and back", async (t) => {
    const egressRoot = await egress(t, 'claude', 'codex')
    const proxy = await providerProxy('codex', { port: 0, egressRoot })
    closeAfter(t, proxy)

    assert.strictEqual((proxy.address() as AddressInfo).address, '127.0.0.1')
    assert.strictEqual(await exchange(proxy, 'hello'), 'codex:hello')
  })

  test('a connection ends when its provider hangs up, and the proxy stays', async (t) => {
    const egressRoot = await mkdtemp(join(tmpdir(), 'egress-'))
    testCleanup(t).after(() => rm(egressRoot, { recursive: true, force: true }))
    const provider = createServer((socket) => socket.destroy())
    provider.listen(join(egressRoot, 'claude.sock'))
    await once(provider, 'listening')
    closeAfter(t, provider)
    const proxy = await providerProxy('claude', { port: 0, egressRoot })
    closeAfter(t, proxy)

    assert.strictEqual(await exchange(proxy, 'hello'), '')
    assert.isTrue(proxy.listening)
  })

  test('a guest starts the proxy of the provider its flags select', async (t) => {
    const options = { port: 0, egressRoot: await egress(t, 'claude') }
    const { selected, isolated, proxy } = await startGuestProvider(
      { INTAKE_VM_CLAUDE_SUBSCRIPTION: '1' },
      options,
    )
    closeAfter(t, proxy!)

    assert.deepEqual(selected, { provider: 'claude', authentication: 'subscription' })
    assert.isFalse(isolated)
    assert.strictEqual(await exchange(proxy!, 'hello'), 'claude:hello')
  })

  test('a tool supervisor and a guest with no provider start none', async () => {
    const supervisor = await startGuestProvider({
      INTAKE_VM_CLAUDE_SUBSCRIPTION: '1',
      INTAKE_VM_TOOL_WORKER: '1',
    })

    assert.isTrue(supervisor.isolated)
    assert.isUndefined(supervisor.proxy)
    assert.deepEqual(await startGuestProvider({}), {
      selected: undefined,
      isolated: false,
      proxy: undefined,
    })
  })

  test("management needs Node's proxy setting and a loopback port of its own", async () => {
    const env = (HTTPS_PROXY?: string, NODE_USE_ENV_PROXY = '1') => ({
      HTTPS_PROXY,
      NODE_USE_ENV_PROXY,
    })
    for (const invalid of [
      env(),
      env('http://127.0.0.1:14317', '0'),
      env('https://127.0.0.1:14317'),
      env('http://localhost:14317'),
      env('http://127.0.0.1:14317/path'),
      env('http://127.0.0.1:0'),
      // The account CLI's own port.
      env('http://127.0.0.1:14316'),
    ]) {
      await expect(startManagementProxy(invalid)).rejects.toThrow('invalid_management_proxy')
    }
  })
})
