import Fastify from 'fastify'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { requestLogging } from './log-controller.ts'

useSystemClock()

describe('log-controller', () => {
  test('Fastify writes no request line of its own, whatever the answer', async (t) => {
    const captured = captureLogs(t)
    const app = Fastify(requestLogging())
    app.get('/ok', async () => 'ok')
    app.get('/broken', async () => {
      throw new Error('broken')
    })
    const statuses = []
    for (const url of ['/ok', '/broken', '/missing']) {
      statuses.push((await app.inject(url)).statusCode)
    }
    await app.close()

    assert.deepEqual(statuses, [200, 500, 404])
    assert.deepEqual(captured.records, [])
  })

  test("a request's logger carries a random ID, never the client's", async (t) => {
    const captured = captureLogs(t)
    const app = Fastify(requestLogging())
    app.get('/', async (request) => {
      request.log.info({ event: 'seen' })
      return request.id
    })
    const headers = { 'request-id': 'theirs' }
    const first = await app.inject({ url: '/', headers })
    const second = await app.inject({ url: '/', headers })
    await app.close()

    assert.match(
      first.body,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    assert.notStrictEqual(first.body, second.body)
    assert.deepEqual(
      captured.records.map((record) => record.request_id),
      [first.body, second.body],
    )
  })
})
