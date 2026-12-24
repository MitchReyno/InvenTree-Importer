import { assert, describe, test } from 'vitest'
import { commandHeaders, typedClient } from './client-runtime.ts'
import { healthReply } from './testing/server.ts'

describe('client-runtime', () => {
  test('a client calls the API at its server’s root, and refuses to be redirected', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = typedClient('http://127.0.0.1:1/app/page?x=1', async (url, init) => {
      calls.push([String(url), init])
      return Response.json(healthReply())
    })

    const { data } = await client.GET('/api/v1/health')

    assert.deepEqual(data, healthReply())
    assert.strictEqual(calls[0][0], 'http://127.0.0.1:1/api/v1/health')
    assert.strictEqual(calls[0][1]?.redirect, 'error')
  })

  test('a command keeps the key it is given', () => {
    assert.deepEqual(commandHeaders('key-1'), { 'idempotency-key': 'key-1' })
  })
})
