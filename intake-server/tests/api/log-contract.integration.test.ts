import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { once } from 'node:events'
import type { FastifyBaseLogger, FastifyRequest } from 'fastify'
import type { Logger } from 'pino'
import { deferred, testCleanup, type TestHooks } from '@invimport/test-kit'
import { until } from '@invimport/test-kit/io'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { database } from '#/db/database.ts'
import { log } from '#/events/log.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import {
  assertGuarantees,
  CALL_SHAPES,
  CONTRACT_ROLE,
  contractRedactor,
  type CallShape,
  type Identifiers,
} from '#test/support/log-contract.ts'
import { captureLogs, type CapturedLogs } from '#test/support/logs.ts'

useSystemClock()

describe('log contract through the web API', () => {
  const ROUTE = '/api/v1/test/contract'

  /** The web API as the web process builds it, with one extra route that runs `handler`. */
  function server(t: TestHooks, handler: (request: FastifyRequest) => unknown) {
    const config = devConfig({
      INTAKE_DEV_API_KEY: 'synthetic-log-contract-key',
      INTAKE_CREDENTIAL_REF: 'fixture',
    })
    const app = createServer(config, { mediaEnabled: false })
    app.get(ROUTE, async (request) => {
      await handler(request)
      return { correlation_id: request.id }
    })
    testCleanup(t).after(() => app.close())
    const host = new URL(config.origin).host

    const send = async () => {
      const response = await app.inject({ url: ROUTE, headers: { host } })
      assert.strictEqual(response.statusCode, 200)
      return (response.json() as { correlation_id: string }).correlation_id
    }

    return { app, send }
  }

  /** What one call wrote, however many other records the request itself wrote around it. */
  function linesOf(captured: CapturedLogs, call: () => void) {
    const before = captured.lines.length
    assert.doesNotThrow(call)
    return captured.lines.slice(before)
  }

  /** Where a server's code can reach a logger, and whether the request's ID must be on the record. */
  const SURFACES: readonly {
    name: string
    run(
      t: TestHooks,
      captured: CapturedLogs,
      shape: CallShape,
    ): Promise<{
      lines: string[]
      requestId: string | undefined
    }>
  }[] = [
    {
      name: 'request.log in the handler',
      async run(t, captured, shape) {
        let lines: string[] = []
        const { send } = server(t, (request) => {
          lines = linesOf(captured, () => shape.call(request.log as Logger))
        })
        const requestId = await send()
        return { lines, requestId }
      },
    },
    {
      name: 'request.log in a callback after the response',
      async run(t, captured, shape) {
        let kept: FastifyBaseLogger | undefined
        const { send } = server(t, (request) => {
          kept = request.log
        })
        const requestId = await send()
        return { lines: linesOf(captured, () => shape.call(kept as Logger)), requestId }
      },
    },
    {
      name: 'fastify.log in the handler',
      async run(t, captured, shape) {
        let lines: string[] = []
        const { app, send } = server(t, () => {
          lines = linesOf(captured, () => shape.call(app.log as Logger))
        })
        const requestId = await send()
        return { lines, requestId }
      },
    },
    {
      name: 'fastify.log outside any request',
      async run(t, captured, shape) {
        const { app } = server(t, () => undefined)
        await app.ready()
        return {
          lines: linesOf(captured, () => shape.call(app.log as Logger)),
          requestId: undefined,
        }
      },
    },
    {
      name: 'log below the route',
      async run(t, captured, shape) {
        let lines: string[] = []
        const { send } = server(t, async () => {
          await Promise.resolve()
          lines = linesOf(captured, () => shape.call(log))
        })
        const requestId = await send()
        return { lines, requestId }
      },
    },
  ]

  for (const surface of SURFACES) {
    for (const shape of CALL_SHAPES) {
      test(`${surface.name}: ${shape.name}`, async (t) => {
        const time = manualClock()
        useClock(t, time.clock)
        const captured = captureLogs(t, { role: CONTRACT_ROLE, redactor: contractRedactor() })

        const { lines, requestId } = await surface.run(t, captured, shape)

        const identifiers: Identifiers = requestId === undefined ? {} : { request_id: requestId }
        const record = assertGuarantees({
          lines,
          level: shape.level,
          time: time.clock.wallNow().toISOString(),
          identifiers,
        })
        shape.check(record, identifiers)
      })
    }
  }

  test('two requests in flight each record under their own ID, from below the route', async (t) => {
    const captured = captureLogs(t)
    const gates = [deferred<void>(), deferred<void>()]
    const both = deferred<void>()
    const entered: string[] = []
    const { send } = server(t, async (request) => {
      const mine = entered.push(request.id) - 1
      if (entered.length === 2) {
        both.resolve()
      }
      await gates[mine]!.promise
      log.warn({ event: 'target_read_absorbed', order: mine })
    })
    const sent = [send(), send()]
    await both.promise
    const written = () =>
      captured.records.filter((record) => record.event === 'target_read_absorbed')
    // The request that entered second finishes its read first.
    gates[1]!.resolve()
    await until('the later request’s record', written, (records) => records.length === 1)
    gates[0]!.resolve()
    await Promise.all(sent)
    assert.deepEqual(
      written().map((record) => [record.order, record.request_id]),
      [
        [1, entered[1]],
        [0, entered[0]],
      ],
    )
    assert.notStrictEqual(entered[0], entered[1])
  })

  test('a timer started before any request records no request ID while a request is in flight', async (t) => {
    const captured = captureLogs(t)
    const fired = deferred<void>()
    // Started before the request, as a sweep's timer is at process start.
    const timer = setInterval(() => {
      log.info({ event: 'sweep_pass', batch_id: 'named-by-the-sweep' })
      fired.resolve()
    }, 1)
    testCleanup(t).after(() => clearInterval(timer))
    let before = 0
    const { send } = server(t, async () => {
      // The request is in flight until the timer has fired at least once more.
      before = captured.records.length
      await fired.promise
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    await send()
    const sweeps = captured.records.slice(before).filter((record) => record.event === 'sweep_pass')
    assert.ok(sweeps.length > 0)
    for (const record of sweeps) {
      assert.strictEqual('request_id' in record, false)
      assert.strictEqual(record.batch_id, 'named-by-the-sweep')
    }
  })

  test('an error on a pooled connection is not recorded under the request that opened it', async (t) => {
    const owned = await isolatedDatabase()
    const db = database(owned.url, 1)
    // The pool closes before the database it connects to is dropped.
    testCleanup(t).after(async () => {
      try {
        await db.close()
      } finally {
        await owned.close()
      }
    })
    const captured = captureLogs(t)
    db.pool.on('error', () => log.warn({ event: 'pool_client_lost' }))
    let backend = 0
    const { send } = server(t, async () => {
      // The pool opens its connection inside this request.
      const result = await db.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      backend = result.rows[0]!.pid
    })
    await send()
    const lost = once(db.pool, 'error')
    await owned.pool.query('SELECT pg_terminate_backend($1)', [backend])
    await lost
    const record = captured.records.find((entry) => entry.event === 'pool_client_lost')
    assert.ok(record)
    assert.strictEqual('request_id' in record, false)
  })

  test('a request logged through request.log leaks no header or query string', async (t) => {
    const captured = captureLogs(t)
    const config = devConfig({
      INTAKE_DEV_API_KEY: 'synthetic-log-contract-key',
      INTAKE_CREDENTIAL_REF: 'fixture',
    })
    const app = createServer(config, { mediaEnabled: false })
    testCleanup(t).after(() => app.close())
    app.get(ROUTE, async (request, reply) => {
      request.log.info({ req: request, res: reply }, 'handled')
      return {}
    })
    const response = await app.inject({
      url: `${ROUTE}?search=hidden-query`,
      headers: { host: new URL(config.origin).host, authorization: 'Bearer hidden-header' },
    })
    assert.strictEqual(response.statusCode, 200)
    const record = captured.records.find((entry) => entry.message === 'handled')
    assert.ok(record)
    assert.deepEqual(record.req, { method: 'GET' })
    assert.deepEqual(record.res, { status: 200 })
    const everything = captured.lines.join('')
    assert.strictEqual(everything.includes('hidden-query'), false)
    assert.strictEqual(everything.includes('hidden-header'), false)
  })
  test('a request\u2019s headers logged as a field never carry the command token', async (t) => {
    const captured = captureLogs(t)
    const { app } = server(t, () => undefined)
    app.get('/api/v1/test/headers', async (request) => {
      log.info({ event: 'headers_seen', headers: request.headers })
      return {}
    })
    const host = new URL(devConfig({ INTAKE_DEV_API_KEY: 'k', INTAKE_CREDENTIAL_REF: 'f' }).origin)
      .host
    const bootstrap = await app.inject({ url: '/api/v1/bootstrap', headers: { host } })
    const token = (bootstrap.json() as { csrf_token: string }).csrf_token
    assert.strictEqual(token.length, 64)
    const response = await app.inject({
      url: '/api/v1/test/headers',
      headers: { host, 'x-intake-csrf': token },
    })
    assert.strictEqual(response.statusCode, 200)
    const record = captured.records.find((entry) => entry.event === 'headers_seen')
    assert.ok(record)
    assert.strictEqual(captured.lines.join('').includes(token), false)
  })
})
