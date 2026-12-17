import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { connect } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import WebSocket from 'ws'
import type { Pool } from 'pg'
import { LIVE_PROTOCOL } from '@invimport/contracts'
import { fail } from '#/capture/model.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import { log } from '#/events/log.ts'
import { captureLogs } from '#test/support/logs.ts'
import { targetHealthReport } from '#/header/binding.service.ts'
import { registerLive } from '#/live/routes.ts'
import { registerFrontendAssets } from '#/api/frontend-assets.ts'
import { registerAttention } from '#/attention/routes.ts'
import { registerOperatorReview } from '#/operator-review/routes.ts'
import { loggedServer, until } from '#test/support/web-logging.ts'

useSystemClock()

describe('web-logging', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

  function databaseError() {
    const error = new pg.DatabaseError('duplicate key value violates unique constraint', 0, 'error')
    error.code = '23505'
    error.detail = 'Key (id)=(1) already exists.'
    return error
  }

  test('a route throwing a database error answers 500 with one request_failed under its correlation ID', async (t) => {
    const server = await loggedServer((app) => {
      app.get('/api/v1/test/broken', async () => {
        throw databaseError()
      })
    })
    testCleanup(t).after(() => server.app.close())
    const response = await server.send({ path: '/api/v1/test/broken' })
    assert.strictEqual(response.status, 500)
    const id = response.json().correlation_id
    await until(() => server.log.records.some((record) => record.event === 'request_completed'))
    const failed = server.log.records.filter((record) => record.event === 'request_failed')
    assert.strictEqual(failed.length, 1)
    assert.strictEqual(failed[0]!.request_id, id)
    assert.strictEqual(failed[0]!.route, '/api/v1/test/broken')
    const error = failed[0]!.error as ErrorRecord
    assert.strictEqual(error.code, 'unexpected_error')
    assert.strictEqual(error.cause!.code, '23505')
    const completed = server.log.records.filter((record) => record.request_id === id)
    assert.deepEqual(
      completed.map((record) => [record.event, record.status]),
      [
        ['request_failed', undefined],
        ['request_completed', 500],
      ],
    )
  })

  test('a record written below a route that read a request body carries the request ID', async (t) => {
    const server = await loggedServer((app) => {
      app.post('/api/v1/test/echo', async (request) => {
        log.info({ event: 'below_route' })
        return request.body
      })
    })
    testCleanup(t).after(() => server.app.close())
    // Sent over a real socket: Fastify resumes after the body from the socket's callback.
    const response = await server.send({
      path: '/api/v1/test/echo',
      method: 'POST',
      headers: server.commandHeaders,
      body: JSON.stringify({ padding: 'x'.repeat(70_000) }),
    })
    assert.strictEqual(response.status, 200)
    await until(() => server.log.records.some((record) => record.event === 'request_completed'))
    const below = server.log.records.filter((record) => record.event === 'below_route')
    assert.strictEqual(below.length, 1)
    const completed = server.log.records.find(
      (record) => record.event === 'request_completed' && record.method === 'POST',
    )
    assert.strictEqual(typeof below[0]!.request_id, 'string')
    assert.strictEqual(below[0]!.request_id, completed!.request_id)
  })

  test('a 409 refusal writes only its request_completed', async (t) => {
    const server = await loggedServer((app) => {
      app.get('/api/v1/test/conflict', async () => fail('revision_conflict', 409))
    })
    testCleanup(t).after(() => server.app.close())
    const before = server.log.records.length
    const response = await server.send({ path: '/api/v1/test/conflict' })
    assert.strictEqual(response.status, 409)
    await until(() => server.log.records.length > before)
    assert.deepEqual(
      server.log.records.slice(before).map((record) => [record.event, record.status]),
      [['request_completed', 409]],
    )
  })

  test('request IDs are random UUIDs and a client x-request-id is ignored', async (t) => {
    const server = await loggedServer(() => undefined)
    testCleanup(t).after(() => server.app.close())
    const before = server.log.records.length
    await server.send({ path: '/api/v1/bootstrap', headers: { 'x-request-id': 'client-chosen' } })
    await server.send({ path: '/api/v1/bootstrap', headers: { 'x-request-id': 'client-chosen' } })
    await until(() => server.log.records.length >= before + 2)
    const ids = server.log.records.slice(before).map((record) => record.request_id as string)
    assert.strictEqual(ids.length, 2)
    for (const id of ids) {
      assert.match(id, UUID)
    }
    assert.notStrictEqual(ids[0], ids[1])
  })

  test('health requests log at debug, and records carry the route pattern, not the path', async (t) => {
    const server = await loggedServer((app) => {
      app.get('/api/v1/test/items/:id', async () => ({ ok: true }))
    })
    testCleanup(t).after(() => server.app.close())
    const before = server.log.records.length
    await server.send({ path: '/api/v1/health' })
    await server.send({ path: '/api/v1/test/items/secret-path-id?query=hidden' })
    await until(() => server.log.records.length >= before + 2)
    const [health, item] = server.log.records.slice(before)
    assert.deepEqual([health!.level, health!.route], ['debug', '/api/v1/health'])
    assert.deepEqual([item!.level, item!.route], ['info', '/api/v1/test/items/:id'])
    assert.strictEqual(JSON.stringify(server.log.records).includes('secret-path-id'), false)
    assert.strictEqual(JSON.stringify(server.log.records).includes('hidden'), false)
  })

  test('Fastify writes one listen record without an address, a client error at debug and no record for a bad body', async (t) => {
    const server = await loggedServer((app) => {
      app.post('/api/v1/test/echo', async (request) => request.body)
    })
    testCleanup(t).after(() => server.app.close())
    // Fastify's own lines are plain messages with no event.
    const listening = server.log.records.filter((record) => record.event === undefined)
    assert.deepEqual(
      listening.map((record) => [record.level, record.message]),
      [['info', 'listening']],
    )
    assert.strictEqual(JSON.stringify(listening).includes('127.0.0.1'), false)

    const before = server.log.records.length
    const socket = connect(server.port, '127.0.0.1')
    await once(socket, 'connect')
    // Read Fastify's 400, so the socket can close.
    socket.resume()
    socket.end('NOT HTTP\r\n\r\n')
    await once(socket, 'close')
    await until(() => server.log.records.length > before)
    assert.deepEqual(
      server.log.records
        .slice(before)
        .map((record) => [record.event, record.level, typeof record.message]),
      [[undefined, 'debug', 'string']],
    )

    const afterClientError = server.log.records.length
    const response = await server.send({
      path: '/api/v1/test/echo',
      method: 'POST',
      headers: server.commandHeaders,
      body: '{"unterminated',
    })
    assert.strictEqual(response.status, 400)
    await until(() => server.log.records.length > afterClientError)
    assert.deepEqual(
      server.log.records.slice(afterClientError).map((record) => [record.event, record.status]),
      [['request_completed', 400]],
    )
  })

  test('a live socket closed on a projection fault writes its warning with the error, and one request record', async (t) => {
    const pool = {
      options: { max: 1 },
      connect: async () => {
        throw new Error('projection database unreachable')
      },
    } as unknown as Pool
    const server = await loggedServer((app, _log, config) => {
      registerLive(app, pool, config, undefined)
    })
    testCleanup(t).after(() => server.app.close())
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/live`, {
      headers: { host: server.host },
      origin: server.origin,
    })
    await once(socket, 'open')
    socket.send(
      JSON.stringify({
        type: 'subscribe',
        protocol: LIVE_PROTOCOL,
        csrf_token: server.commandHeaders['x-intake-csrf'],
        cursors: [],
      }),
    )
    const [code] = (await once(socket, 'close')) as [number]
    assert.strictEqual(code, 1012)
    await until(() => server.log.records.some((record) => record.event === 'live_socket_closed'))
    const closed = server.log.records.find((record) => record.event === 'live_socket_closed')!
    assert.strictEqual(closed.level, 'warn')
    assert.strictEqual(closed.reason, 'projection_unavailable')
    assert.strictEqual(
      (closed.error as ErrorRecord).cause!.message,
      'projection database unreachable',
    )
    const live = server.log.records.filter(
      (record) => record.event === 'request_completed' && record.route === '/api/v1/live',
    )
    assert.deepEqual(
      live.map((record) => record.status),
      [101],
    )
  })

  test('a client leaving while the handler works, then the handler throwing, gives request_failed and request_aborted', async (t) => {
    let entered!: () => void
    const handlerEntered = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release!: () => void
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const server = await loggedServer((app) => {
      app.get('/api/v1/test/slow', async () => {
        entered()
        await released
        throw databaseError()
      })
    })
    testCleanup(t).after(() => server.app.close())
    const before = server.log.records.length
    const socket = connect(server.port, '127.0.0.1')
    await once(socket, 'connect')
    socket.write(`GET /api/v1/test/slow HTTP/1.1\r\nHost: ${server.host}\r\n\r\n`)
    await handlerEntered
    socket.destroy()
    await until(() => server.log.records.some((record) => record.event === 'request_aborted'))
    release()
    await until(() => server.log.records.some((record) => record.event === 'request_failed'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(
      server.log.records
        .slice(before)
        .map((record) => record.event)
        .sort(),
      ['request_aborted', 'request_failed'],
    )
  })

  test('a failing target-health scope read warns once with its cause and recovers only after a read works', (t) => {
    const log = captureLogs(t)
    const report = targetHealthReport()
    const cause = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' })
    const scopeEvents = () =>
      log.records.filter((record) => String(record.event).startsWith('target_health_scope'))
    report('unavailable', 5, cause)
    report('unavailable', 5, cause)
    assert.deepEqual(
      scopeEvents().map((record) => record.event),
      ['target_health_scope_failed'],
    )
    const warning = scopeEvents()[0]!
    assert.strictEqual(warning.level, 'warn')
    assert.strictEqual(JSON.stringify(warning.error).includes('connection refused'), true)
    assert.strictEqual(JSON.stringify(warning.error).includes('ECONNREFUSED'), true)
    report('reachable', 5)
    report('reachable', 5)
    assert.deepEqual(
      scopeEvents().map((record) => record.event),
      ['target_health_scope_failed', 'target_health_scope_recovered'],
    )
    assert.strictEqual(log.records.filter((record) => record.event === 'target_health').length, 4)
  })

  /** A request-ID's `request_failed` error, once its terminal record is in. */
  async function failedError(server: Awaited<ReturnType<typeof loggedServer>>, id: string) {
    await until(() =>
      server.log.records.some(
        (record) => record.request_id === id && record.event === 'request_completed',
      ),
    )
    const failed = server.log.records.filter(
      (record) => record.request_id === id && record.event === 'request_failed',
    )
    assert.strictEqual(failed.length, 1)
    return failed[0]!.error as ErrorRecord
  }

  test("a foreign failure in a read model's routes leads with that module's error and the route's id", async (t) => {
    const batch = '00000000-0000-4000-8000-000000000001'
    const server = await loggedServer((app, _log, config) => {
      registerAttention(app, config, async () => {
        throw databaseError()
      })
    })
    testCleanup(t).after(() => server.app.close())
    const response = await server.send({ path: `/api/v1/batches/${batch}/attention` })
    assert.strictEqual(response.status, 500)
    assert.strictEqual(response.json().code, 'internal_error')
    const error = await failedError(server, response.json().correlation_id as string)
    assert.strictEqual(error.code, 'attention_read_failed')
    assert.deepEqual(error.context, { batch_id: batch })
    assert.strictEqual(error.cause!.code, '23505')
  })

  test("a database failure in Operator Review's routes leads with its own error and the batch id", async (t) => {
    const batch = '00000000-0000-4000-8000-000000000002'
    // Refuses every query and checkout, as a stopped database does.
    const refused = () =>
      Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    const pool = { query: refused, connect: refused } as unknown as Pool
    const server = await loggedServer((app, _log, config) => {
      registerOperatorReview(app, pool, config as never)
    })
    testCleanup(t).after(() => server.app.close())
    const response = await server.send({ path: `/api/v1/batches/${batch}/operator-review` })
    assert.strictEqual(response.status, 500, response.text)
    const error = await failedError(server, response.json().correlation_id as string)
    assert.strictEqual(error.code, 'operator_review_failed')
    assert.deepEqual(error.context, { batch_id: batch })
    assert.match(JSON.stringify(error.cause), /ECONNREFUSED/)
  })

  test('an unknown API path the static fallback answers is an info record with no route; an asset stays quiet', async (t) => {
    const dist = await mkdtemp(join(tmpdir(), 'web-logging-dist-'))
    testCleanup(t).after(() => rm(dist, { recursive: true, force: true }))
    await writeFile(join(dist, 'index.html'), '<!doctype html>')
    await writeFile(join(dist, 'app.js'), 'export {}')
    const server = await loggedServer((app) => registerFrontendAssets(app, dist, undefined))
    testCleanup(t).after(() => server.app.close())
    const asset = await server.send({ path: '/app.js' })
    const missing = await server.send({ path: '/api/v1/no-such-endpoint?secret=never-logged' })
    assert.strictEqual(asset.status, 200)
    assert.strictEqual(missing.status, 404)
    await until(
      () => server.log.records.filter((record) => record.event === 'request_completed').length >= 3,
    )
    const terminal = server.log.records
      .filter((record) => record.event === 'request_completed' && record.method === 'GET')
      .filter((record) => record.status !== 200 || record.route !== '/api/v1/bootstrap')
      .map((record) => [record.route, record.status, record.level])
    assert.deepEqual(terminal, [
      ['/*', 200, 'debug'],
      [null, 404, 'info'],
    ])
    assert.strictEqual(JSON.stringify(server.log.records).includes('never-logged'), false)
    assert.strictEqual(JSON.stringify(server.log.records).includes('no-such-endpoint'), false)
  })
})
