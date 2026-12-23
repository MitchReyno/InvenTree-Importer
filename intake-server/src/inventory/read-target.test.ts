import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { assert, describe, test, type TestContext } from 'vitest'
import type { DevConfig } from '#/config.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { configureReadTarget, readTargetBinding } from './read-target.ts'

useSystemClock()

const config: DevConfig = {
  origin: 'http://127.0.0.1:4310',
  actorId: '11111111-1111-4111-8111-111111111111',
  targetId: '22222222-2222-4222-8222-222222222222',
  targetContextId: '33333333-3333-4333-8333-333333333333',
  credentialRef: 'local',
  apiKey: 'environment-token',
}

/** An InvenTree stand-in that answers every request and keeps what it was sent. */
async function inventree(t: TestContext) {
  const seen: { method?: string; path?: string; headers: IncomingHttpHeaders }[] = []
  const server = createServer((request, response) => {
    seen.push({ method: request.method, path: request.url, headers: request.headers })
    response.setHeader('content-type', 'application/json')
    response.end('[]')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  )
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

describe('read-target', () => {
  test('a binding needs an origin and a configured key, and names the bare origin', () => {
    assert.deepEqual(readTargetBinding(config, 'https://parts.example/'), {
      origin: 'https://parts.example',
      targetContextId: config.targetContextId,
    })
    assert.isUndefined(readTargetBinding(config, undefined))
    assert.isUndefined(readTargetBinding({ ...config, apiKey: undefined }, 'https://a.example'))
    assert.isUndefined(readTargetBinding({ ...config, apiKey: '  ' }, 'https://a.example'))
    assert.isUndefined(
      readTargetBinding({ ...config, credentialRef: 'unconfigured' }, 'https://a.example'),
    )
    assert.isUndefined(configureReadTarget(config, undefined, null))
  })

  test('each read sends the token in use then: saved, replaced or back to the environment', async (t) => {
    const savedAt = '2026-01-01T00:00:00.000Z'
    const { origin, seen } = await inventree(t)
    const target = configureReadTarget(config, origin, { token: 'saved', savedAt })!
    const binding = { targetId: config.targetId, contextId: config.targetContextId }
    const read = async () => {
      const response = await target.transport.read(binding, { kind: 'get_part', pk: '7' })
      await response.text()
    }
    await read()
    target.holder.replace({ token: 'replaced', savedAt })
    await read()
    target.holder.revert()
    await read()

    assert.deepEqual(
      seen.map((request) => [request.path, request.headers.authorization]),
      [
        ['/api/part/7/', 'Token saved'],
        ['/api/part/7/', 'Token replaced'],
        ['/api/part/7/', 'Token environment-token'],
      ],
    )
  })

  test('checking a candidate reads with that token and leaves the one in use alone', async (t) => {
    const { origin, seen } = await inventree(t)
    const target = configureReadTarget(config, origin, null)!
    const response = await target.probeWith('candidate-token')
    await response.text()

    assert.strictEqual(response.status, 200)
    assert.lengthOf(seen, 1)
    assert.strictEqual(seen[0]!.method, 'GET')
    assert.strictEqual(seen[0]!.headers.authorization, 'Token candidate-token')
    assert.strictEqual(target.holder.current(), 'environment-token')
    assert.strictEqual(target.holder.state().credential_source, 'environment')
  })
})
