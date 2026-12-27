import type { Socket } from 'node:net'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { sleep } from '#/time/clock.ts'
import { holdConnection } from './hold-connection.ts'

useSystemClock()

/** The server's own limit (`server.ts` has 10 s), and a reply that takes longer. */
const USUAL_MS = 100
const REPLY_MS = 400

/** A real listener whose one route replies late, after `hold` has seen the request. */
async function slowServer(
  t: TestHooks,
  hold: (request: FastifyRequest, reply: FastifyReply) => void,
) {
  const app = Fastify({ connectionTimeout: USUAL_MS, requestTimeout: USUAL_MS })
  testCleanup(t).after(() => app.close())
  const sockets: Socket[] = []
  app.server.on('connection', (socket) => sockets.push(socket))
  app.get('/', async (request, reply) => {
    hold(request, reply)
    await sleep(REPLY_MS)
    return 'late'
  })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  return { app, url, sockets }
}

describe('hold-connection', () => {
  test('a held connection outlives the server’s limit, which then applies again', async (t) => {
    const { url, sockets } = await slowServer(t, (request, reply) =>
      holdConnection(request, reply, REPLY_MS * 10),
    )

    const reply = await fetch(url)

    assert.strictEqual(await reply.text(), 'late')
    await expect.poll(() => sockets[0].timeout).toBe(USUAL_MS)
  })

  test('without it, or once its own time is over, the client gets no reply', async (t) => {
    for (const hold of [
      () => undefined,
      (request: FastifyRequest, reply: FastifyReply) => holdConnection(request, reply, USUAL_MS),
    ]) {
      const { url } = await slowServer(t, hold)
      await expect(fetch(url)).rejects.toThrow('fetch failed')
    }
  })

  test('an injected request has no connection to hold', async (t) => {
    const { app } = await slowServer(t, (request, reply) => holdConnection(request, reply, 1))

    assert.strictEqual((await app.inject('/')).body, 'late')
  })
})
