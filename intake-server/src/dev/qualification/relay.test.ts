import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { assert, describe, expect, test } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { relay } from './relay.ts'

useSystemClock()

describe('relay', () => {
  const WRITE = { name: 'the order', path: /^\/api\/order\/po\/$/ }

  /** An InvenTree that answers all but a note with what it was asked, behind a relay losing `WRITE`'s reply. */
  async function relayed(t: TestHooks) {
    const asked: string[] = []
    const upstream = createServer(async (request, response) => {
      let body = ''
      for await (const chunk of request) {
        body += chunk
      }
      asked.push(`${request.method} ${request.url} ${body}`)
      if (request.url === '/api/note/') {
        response.destroy()
        return
      }
      if (request.url === '/api/stock/') {
        response.writeHead(201, { 'content-length': '10' })
        response.write('cut', () => response.destroy())
        return
      }
      response.writeHead(201, { 'x-kept': 'yes' })
      response.end(`${request.headers.authorization} ${body}`)
    })
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const { port } = upstream.address() as AddressInfo
    const server = await relay(0, `http://127.0.0.1:${port}`, [WRITE])
    testCleanup(t).after(async () => {
      await server.close()
      upstream.close()
    })
    const send = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        headers: { authorization: 'Token x' },
        ...init,
      })
    return { asked, send, server }
  }

  test('the first reply to a write is lost once InvenTree has answered it, and no other', async (t) => {
    const { asked, send, server } = await relayed(t)
    const order = { method: 'POST', body: '{"a":1}' }

    assert.strictEqual((await send('/api/order/po/?limit=1')).status, 201)
    await expect(send('/api/order/po/', order)).rejects.toThrow('fetch failed')
    assert.deepEqual(server.lost, [{ name: 'the order', status: 201 }])
    assert.strictEqual((await send('/api/order/po/', order)).status, 201)

    assert.deepEqual(asked, [
      'GET /api/order/po/?limit=1 ',
      'POST /api/order/po/ {"a":1}',
      'POST /api/order/po/ {"a":1}',
    ])
    assert.lengthOf(server.lost, 1)
  })

  test('anything else is passed on and back as it came', async (t) => {
    const { send } = await relayed(t)
    const reply = await send('/api/order/po/7/issue/', { method: 'POST', body: '{}' })
    assert.strictEqual(reply.headers.get('x-kept'), 'yes')
    assert.strictEqual(await reply.text(), 'Token x {}')
  })

  test('an InvenTree that gives no answer leaves the app without one', async (t) => {
    const { send, server } = await relayed(t)
    await expect(send('/api/note/', { method: 'POST' })).rejects.toThrow('fetch failed')
    assert.deepEqual(server.lost, [])
  })

  test('a reply cut short ends the app’s too', async (t) => {
    const { send } = await relayed(t)
    await expect(send('/api/stock/').then((reply) => reply.text())).rejects.toThrow()
  })
})
