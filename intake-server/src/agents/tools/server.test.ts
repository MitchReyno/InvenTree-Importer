import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { createConnection } from 'node:net'
import { deferred, testCleanup } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { captureLogs } from '#test/support/logs.ts'
import { processRedactor } from '#/redaction/secrets.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'

useSystemClock()

describe('session tool server', () => {
  const token = 'A'.repeat(43)

  /** A server whose capability lookup fails with an error that quotes the token. */
  async function failingServer(t: TestContext) {
    const { pool } = fakePool([
      {
        match: /./,
        reply: () => {
          throw new Error(`connection reset while reading ${token}`)
        },
      },
    ])
    const log = captureLogs(t)
    const server = await startSessionToolServer({
      pool,
      // Never read: the request fails before a tool runs.
      config: {} as ProcessingConfig,
      statusIntervalMs: 0,
    })
    return { server, log }
  }

  const post = (url: string, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })

  test('a failed capability lookup is logged with its cause and answered 500', async (t) => {
    const { server, log } = await failingServer(t)
    testCleanup(t).after(() => server.close())
    const response = await post(server.url, { authorization: `Bearer ${token}` })
    assert.strictEqual(response.status, 500)
    assert.deepEqual(await response.json(), { error: 'tool_request_failed' })
    const failed = log.records.find((record) => record.event === 'tool_request_failed')
    assert.ok(failed, JSON.stringify(log.records))
    assert.strictEqual(failed.level, 'error')
    assert.strictEqual(failed.method, 'POST')
    assert.strictEqual(typeof failed.request_id, 'string')
    const line = log.lines.find((text) => text.includes('"tool_request_failed"'))!
    assert.match(line, /connection reset while reading/)
    assert.strictEqual(line.includes(token), false, 'the capability is redacted')
    const completed = log.records.find((record) => record.event === 'tool_request_completed')
    assert.strictEqual(completed?.status, 500)
  })

  test('a request without a capability is refused without a failure record', async (t) => {
    const { server, log } = await failingServer(t)
    testCleanup(t).after(() => server.close())
    const response = await post(server.url)
    assert.strictEqual(response.status, 401)
    assert.strictEqual(
      log.records.some((record) => record.event === 'tool_request_failed'),
      false,
    )
  })

  test('a value not shaped like a capability is refused without being looked up or registered', async (t) => {
    const { server, log } = await failingServer(t)
    testCleanup(t).after(() => server.close())
    const response = await post(server.url, { authorization: 'Bearer request_failed' })
    assert.strictEqual(response.status, 401)
    assert.strictEqual(
      log.records.some((record) => record.event === 'tool_request_failed'),
      false,
      'the failing lookup was not called',
    )
    assert.strictEqual(processRedactor().redact('tool_request_failed'), 'tool_request_failed')
  })

  test('close destroys an unused socket that never sent a request without waiting for the peer', async (t) => {
    const { server } = await failingServer(t)
    const { hostname, port } = new URL(server.url)
    const socket = createConnection({ host: hostname, port: Number(port) })
    testCleanup(t).after(() => {
      socket.destroy()
    })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    // Let the loopback server accept the connection before close() runs.
    await new Promise((resolve) => {
      setTimeout(resolve, 25)
    })
    const peerClosed = new Promise<void>((resolve) => {
      socket.once('close', resolve)
    })
    const closing = server.close()
    const closeResult = await Promise.race([
      closing.then(() => 'closed' as const),
      new Promise<'timed_out'>((resolve) => {
        setTimeout(() => {
          resolve('timed_out')
        }, 500)
      }),
    ])
    if (closeResult === 'timed_out') {
      socket.destroy()
      await closing
    }
    assert.strictEqual(closeResult, 'closed', 'close should not wait on a zero-request socket')
    await peerClosed
  })

  test('close waits for an in-flight request to finish before shutting down', async (t) => {
    const started = deferred<void>()
    const release = deferred<void>()
    const { pool } = fakePool([
      {
        match: /./,
        reply: async () => {
          started.resolve()
          await release.promise
          return { rows: [], rowCount: 0 }
        },
      },
    ])
    const server = await startSessionToolServer({
      pool,
      config: {} as ProcessingConfig,
      statusIntervalMs: 0,
    })
    testCleanup(t).after(async () => {
      release.resolve()
      await server.close()
    })
    const responsePromise = post(server.url, {
      authorization: `Bearer ${token}`,
      connection: 'close',
    })
    await started.promise
    let closed = false
    const closing = server.close().then(() => {
      closed = true
    })
    await new Promise((resolve) => {
      setTimeout(resolve, 50)
    })
    assert.strictEqual(closed, false, 'close must wait while a request is in flight')
    release.resolve()
    const response = await responsePromise
    assert.strictEqual(response.status, 401)
    await response.text()
    await closing
    assert.strictEqual(closed, true)
  })
})
