import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { describe, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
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
})
