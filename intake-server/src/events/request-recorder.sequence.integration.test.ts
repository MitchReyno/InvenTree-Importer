import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { connect, type Socket } from 'node:net'
import WebSocket from 'ws'
import type { Pool } from 'pg'
import { registerLive } from '#/live/routes.ts'
import type { LogRecord } from '#/events/log.ts'
import { loggedServer, until } from '#test/support/web-logging.ts'
import { describe } from 'node:test'

useSystemClock()

describe('request-recorder-sequence', () => {
  const SEEDS = Number(process.env.RECORDER_SEQUENCE_SEEDS ?? 25)
  const LIVE = '/api/v1/live'
  const OK = '/api/v1/test/ok'
  const THROW = '/api/v1/test/throw'
  const WAIT = '/api/v1/test/wait/:key'
  const ECHO = '/api/v1/test/echo'

  /** A record reduced to what a scenario can predict: event, route, status and upgrade refusal. */
  type Expected = readonly [
    event: string,
    route: string,
    status?: number | 'no status',
    refused?: boolean,
  ]

  function mulberry32(seed: number) {
    let state = seed >>> 0
    return () => {
      state = (state + 0x6d2b79f5) >>> 0
      let t = state
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  /** Pauses a request at a named point until the scenario releases it. */
  class Gates {
    private readonly gates = new Map<string, { entered: () => void; released: Promise<void> }>()
    private readonly waiters = new Map<string, Promise<void>>()
    private readonly releases = new Map<string, () => void>()

    open(key: string) {
      let entered!: () => void
      this.waiters.set(key, new Promise<void>((resolve) => (entered = resolve)))
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      this.releases.set(key, release)
      this.gates.set(key, { entered, released })
    }

    async pass(key: string) {
      const gate = this.gates.get(key)
      if (gate) {
        gate.entered()
        await gate.released
      }
    }

    entered(key: string) {
      return this.waiters.get(key)!
    }

    release(key: string) {
      this.releases.get(key)?.()
    }
  }

  type Server = Awaited<ReturnType<typeof loggedServer>>

  interface Context {
    server: Server
    gates: Gates
    next: () => string
  }

  function raw(server: Server) {
    const socket = connect(server.port, '127.0.0.1')
    socket.on('error', () => undefined)
    socket.resume()
    return socket
  }

  async function request(server: Server, text: string): Promise<Socket> {
    const socket = raw(server)
    await once(socket, 'connect')
    socket.write(text)
    return socket
  }

  function upgradeText(
    server: Server,
    path: string,
    options: {
      host?: string
      origin?: string | null
      key?: string
      pause?: string
      method?: string
    } = {},
  ) {
    return [
      `${options.method ?? 'GET'} ${path} HTTP/1.1`,
      `Host: ${options.host ?? server.host}`,
      ...(options.origin === null ? [] : [`Origin: ${options.origin ?? server.origin}`]),
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Key: ${options.key ?? randomBytes(16).toString('base64')}`,
      ...(options.pause ? [`x-test-pause: ${options.pause}`] : []),
      '',
      '',
    ].join('\r\n')
  }

  const closed = (socket: Socket) =>
    socket.destroyed ? Promise.resolve() : once(socket, 'close').then(() => undefined)

  /** Each ending: what it does, and the records it must leave. */
  const SCENARIOS: Record<string, (context: Context) => Promise<Expected[]>> = {
    async finish({ server }) {
      await server.send({ path: OK })
      return [['request_completed', OK, 200]]
    },
    async handlerThrows({ server }) {
      await server.send({ path: THROW })
      return [
        ['request_failed', THROW],
        ['request_completed', THROW, 500],
      ]
    },
    async closeBeforeHandler({ server, gates, next }) {
      const key = next()
      gates.open(`pre:${key}`)
      const socket = await request(
        server,
        `GET /api/v1/test/wait/${key}?phase=pre HTTP/1.1\r\nHost: ${server.host}\r\n\r\n`,
      )
      await gates.entered(`pre:${key}`)
      socket.destroy()
      await new Promise((resolve) => setTimeout(resolve, 20))
      gates.release(`pre:${key}`)
      return [['request_aborted', WAIT]]
    },
    async closeDuringHandler({ server, gates, next }) {
      const key = next()
      gates.open(`during:${key}`)
      const socket = await request(
        server,
        `GET /api/v1/test/wait/${key}?phase=during HTTP/1.1\r\nHost: ${server.host}\r\n\r\n`,
      )
      await gates.entered(`during:${key}`)
      socket.destroy()
      await new Promise((resolve) => setTimeout(resolve, 20))
      gates.release(`during:${key}`)
      return [['request_aborted', WAIT]]
    },
    async closeDuringHandlerThenThrow({ server, gates, next }) {
      const key = next()
      gates.open(`during:${key}`)
      const socket = await request(
        server,
        `GET /api/v1/test/wait/${key}?phase=during&outcome=throw HTTP/1.1\r\nHost: ${server.host}\r\n\r\n`,
      )
      await gates.entered(`during:${key}`)
      socket.destroy()
      await new Promise((resolve) => setTimeout(resolve, 20))
      gates.release(`during:${key}`)
      return [
        ['request_aborted', WAIT],
        ['request_failed', WAIT],
      ]
    },
    async closeAfterHandler({ server }) {
      const socket = await request(server, `GET ${OK} HTTP/1.1\r\nHost: ${server.host}\r\n\r\n`)
      await once(socket, 'data')
      socket.destroy()
      return [['request_completed', OK, 200]]
    },
    async partialUpload({ server }) {
      const headers = Object.entries({ ...server.commandHeaders, 'content-length': '100' })
        .map(([name, value]) => `${name}: ${value}`)
        .join('\r\n')
      const socket = await request(
        server,
        `POST ${ECHO} HTTP/1.1\r\nHost: ${server.host}\r\n${headers}\r\n\r\n{"partial":`,
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      socket.destroy()
      return [['request_aborted', ECHO]]
    },
    async rootGuardRefusal({ server }) {
      await server.send({ path: OK, headers: { host: 'evil.example' } })
      return [['request_completed', OK, 403]]
    },
    async rootGuardRefusesUpgrade({ server }) {
      await closed(await request(server, upgradeText(server, LIVE, { host: 'evil.example' })))
      return [['request_completed', LIVE, 403]]
    },
    async liveRouteRefusesUpgrade({ server }) {
      // No Origin: the root guard lets a GET through, and the live route refuses it after marking.
      const socket = await request(server, upgradeText(server, LIVE, { origin: null }))
      let answer = ''
      socket.on('data', (chunk: Buffer) => {
        answer += chunk.toString()
      })
      await closed(socket)
      assert.match(answer, /^HTTP\/1\.1 403/)
      assert.match(answer, /live_unavailable/)
      return [['request_completed', LIVE, 403]]
    },
    async handshakeRefusesMalformedKey({ server }) {
      await closed(await request(server, upgradeText(server, LIVE, { key: 'not-a-key' })))
      return [['request_completed', LIVE, 'no status', true]]
    },
    async headUpgradeToLive({ server }) {
      // Fastify answers a HEAD itself as HTTP, so the response decides the record.
      const socket = await request(server, upgradeText(server, LIVE, { method: 'HEAD' }))
      let answer = ''
      socket.on('data', (chunk: Buffer) => {
        answer += chunk.toString()
      })
      await until(() => answer.includes('\r\n\r\n'))
      socket.destroy()
      assert.match(answer, /^HTTP\/1\.1 404/)
      return [['request_completed', LIVE, 404]]
    },
    async upgradeToOrdinaryRoute({ server }) {
      await closed(await request(server, upgradeText(server, OK)))
      return [['request_completed', OK, 200]]
    },
    async leavesBeforeHandoff({ server, gates, next }) {
      const key = next()
      gates.open(`upgrade:${key}`)
      const socket = await request(server, upgradeText(server, LIVE, { pause: key }))
      await gates.entered(`upgrade:${key}`)
      socket.destroy()
      await new Promise((resolve) => setTimeout(resolve, 20))
      gates.release(`upgrade:${key}`)
      return [['request_aborted', LIVE]]
    },
    async acceptedUpgrade({ server }) {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}${LIVE}`, {
        headers: { host: server.host },
        origin: server.origin,
      })
      await once(socket, 'open')
      socket.close()
      await once(socket, 'close')
      return [['request_completed', LIVE, 101]]
    },
  }

  const TERMINAL = new Set(['request_completed', 'request_aborted'])

  function reduced(record: LogRecord): Expected {
    return record.event === 'request_failed'
      ? [String(record.event), String(record.route)]
      : ([
          String(record.event),
          String(record.route),
          ...(record.event === 'request_completed'
            ? ['status' in record ? (record.status as number) : 'no status']
            : []),
          ...(record.upgrade_refused ? [true] : []),
        ] as unknown as Expected)
  }

  const key = (entry: Expected) => JSON.stringify(entry)

  async function serverWithRoutes(gates: Gates, onPreClose: () => void = () => undefined) {
    const pool = {
      options: { max: 1 },
      connect: async () => {
        throw new Error('no projection database in this test')
      },
    } as unknown as Pool
    return loggedServer((app, log, config) => {
      app.addHook('preValidation', async (request) => {
        const pause = request.headers['x-test-pause']
        if (typeof pause === 'string') {
          await gates.pass(`upgrade:${pause}`)
        }
      })
      app.get(OK, async () => ({ ok: true }))
      app.get(THROW, async () => {
        throw new Error('handler failed')
      })
      app.get<{ Params: { key: string }; Querystring: { phase?: string; outcome?: string } }>(
        WAIT,
        {
          preHandler: async (request) => {
            if (request.query.phase === 'pre') {
              await gates.pass(`pre:${request.params.key}`)
            }
          },
        },
        async (request) => {
          if (request.query.phase === 'during') {
            await gates.pass(`during:${request.params.key}`)
          }
          if (request.query.outcome === 'throw') {
            throw new Error('handler failed after the client left')
          }
          return { ok: true }
        },
      )
      app.post(ECHO, async (request) => request.body)
      // Fastify marks itself closing just before these hooks run.
      app.addHook('preClose', async () => onPreClose())
      registerLive(app, pool, config, undefined, log)
    })
  }

  test('every request that reaches onRequest gets exactly one terminal record, whatever ends it', async () => {
    const names = Object.keys(SCENARIOS)
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const random = mulberry32(seed)
      const steps = Array.from(
        { length: 6 + Math.floor(random() * 6) },
        () => names[Math.floor(random() * names.length)]!,
      )
      const gates = new Gates()
      const server = await serverWithRoutes(gates)
      let counter = 0
      const context: Context = { server, gates, next: () => `${seed}-${(counter += 1)}` }
      try {
        const expected: Expected[] = []
        let index = 0
        while (index < steps.length) {
          // A group of up to three endings at once, so records from concurrent requests interleave.
          const group = steps.slice(index, index + 1 + Math.floor(random() * 3))
          index += group.length
          const before = server.log.records.length
          const results = await Promise.all(group.map((name) => SCENARIOS[name]!(context)))
          const wanted = results.flat()
          expected.push(...wanted)
          const terminalWanted = wanted.filter(([event]) => TERMINAL.has(event)).length
          await until(
            () =>
              server.log.records
                .slice(before)
                .filter((record) => TERMINAL.has(String(record.event))).length >= terminalWanted,
          )
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
        const records = server.log.records.filter(
          (record) => TERMINAL.has(String(record.event)) || record.event === 'request_failed',
        )
        // The bootstrap read the server helper makes is recorded too.
        const actual = records.map(reduced).filter((entry) => entry[1] !== '/api/v1/bootstrap')
        assert.deepEqual(actual.map(key).sort(), expected.map(key).sort())
        const terminalIds = records
          .filter((record) => TERMINAL.has(String(record.event)))
          .map((record) => record.request_id)
        assert.equal(
          new Set(terminalIds).size,
          terminalIds.length,
          'a request has two terminal records',
        )
        for (const failed of records.filter((record) => record.event === 'request_failed')) {
          assert.ok(
            terminalIds.includes(failed.request_id),
            'request_failed without a terminal record',
          )
        }
      } catch (error) {
        throw new Error(`seed ${seed}: ${steps.join(', ')}`, { cause: error })
      } finally {
        await server.app.close()
      }
    }
  })

  test('a request Fastify answers with 503 while draining has no record', async () => {
    const gates = new Gates()
    let socket!: Socket
    const server = await serverWithRoutes(gates, () => {
      // Sent once Fastify is closing, on a connection whose first request is still in flight.
      socket.write(`GET ${OK} HTTP/1.1\r\nHost: ${server.host}\r\n\r\n`)
      setTimeout(() => gates.release('during:drain'), 50)
    })
    gates.open('during:drain')
    socket = raw(server)
    await once(socket, 'connect')
    let received = ''
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString()
    })
    socket.write(
      `GET /api/v1/test/wait/drain?phase=during HTTP/1.1\r\nHost: ${server.host}\r\n\r\n`,
    )
    await gates.entered('during:drain')
    await server.app.close()
    await until(() => received.includes('HTTP/1.1 503'))
    socket.destroy()
    const routes = server.log.records
      .filter((record) => TERMINAL.has(String(record.event)))
      .map((record) => [record.route, record.status])
    assert.deepEqual(routes, [
      ['/api/v1/bootstrap', 200],
      [WAIT, 200],
    ])
  })
})
