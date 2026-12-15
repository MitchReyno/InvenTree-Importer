import { useSystemClock } from '#test/support/clocks.ts'
import { discardLog } from '#/events/log.ts'
import { test, describe, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { schemas } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { Agent, request as httpRequest } from 'node:http'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { until } from '@invimport/test-kit/io'
import { captureLogs } from '#test/support/logs.ts'

useSystemClock()

describe('session-tool-refusal', () => {
  // The Ajv copy the contracts package compiles with, reached from that package.
  const Ajv2020 = createRequire(import.meta.resolve('@invimport/contracts'))('ajv/dist/2020')
    .default as { prototype: { compile: (schema: unknown) => unknown } }

  test('a rejected tool argument lists its issues only once the call holds no connection', async () => {
    const fixture = await processingFixture()
    const pool = fixture.runner.pool
    const server = await startSessionToolServer({
      log: discardLog(),
      pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    // Connections checked out of the tool server's pool when the original, inlined schema compiles,
    // which only listing issues does: the shared check compiles the rewritten form. A call's
    // transaction holds a connection until it ends.
    const heldAtListing: number[] = []
    const compile = Ajv2020.prototype.compile
    Ajv2020.prototype.compile = function (this: unknown, schema: unknown) {
      if (schema === schemas.SessionProposeArgs) {
        heldAtListing.push(pool.totalCount - pool.idleCount)
      }
      return compile.call(this, schema)
    }
    const client = new Client({ name: 'session-tool-refusal-test', version: '1' })
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA)
      const token = await transaction(pool, (db) => issueSessionCapability(db, session.attempt))
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      )
      const result = await client.callTool({ name: 'propose', arguments: { proposal: {} } })
      const output = result.structuredContent as { error?: string; issues?: unknown[] }

      assert.equal(output.error, 'validation_failed')
      assert.ok(output.issues?.length)
      assert.deepEqual(heldAtListing, [0])
    } finally {
      Ajv2020.prototype.compile = compile
      await client.close()
      await server.close()
      await fixture.dispose()
    }
  })

  test('two requests on one kept-alive connection each get a completed record with the status the client saw', async (t) => {
    // TODO(#846): teardown should release the agent and server before the fixture.
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const log = captureLogs(t)
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      config: fixture.config,
      statusIntervalMs: 0,
      log: discardLog(),
    })
    testCleanup(t).after(() => server.close())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    const token = await transaction(fixture.runner.pool, (db) =>
      issueSessionCapability(db, session.attempt),
    )
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    testCleanup(t).after(() => agent.destroy())
    const initialize = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'keep-alive-test', version: '1' },
      },
    })
    const post = () =>
      new Promise<{ status: number; reused: boolean }>((resolve, reject) => {
        const req = httpRequest(
          server.url,
          {
            agent,
            method: 'POST',
            headers: {
              authorization: `Bearer ${token}`,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
          },
          (res) => {
            res.resume()
            res.on('end', () => resolve({ status: res.statusCode!, reused: req.reusedSocket }))
          },
        )
        req.on('error', reject)
        req.end(initialize)
      })

    const first = await post()
    // The injected fault: the transport's scope check throws, which the SDK answers with a 500.
    vi.spyOn(
      WebStandardStreamableHTTPServerTransport.prototype as unknown as Record<string, () => never>,
      '_checkScopeChallenge',
    ).mockImplementation(() => {
      throw new Error('scope_check_fault')
    })
    const second = await post()

    assert.equal(first.status, 200)
    assert.equal(second.status, 500)
    assert.equal(second.reused, true, 'both requests used one connection')
    const completed = () =>
      log.records.filter((record) => record.event === 'tool_request_completed')
    // Before the connection closes.
    await until('both completed records', completed, (records) => records.length === 2)
    assert.deepEqual(
      completed().map((record) => record.status),
      [first.status, second.status],
    )
    assert.notEqual(completed()[0].request_id, completed()[1].request_id)
    assert.equal(
      log.records.some((record) => record.event === 'tool_request_failed'),
      false,
    )
  })

  test('a tool that fails is recorded under the ID of the request that called it', async (t) => {
    const fixture = await processingFixture()
    const pool = fixture.runner.pool
    const log = captureLogs(t)
    const server = await startSessionToolServer({
      log: discardLog(),
      pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    const client = new Client({ name: 'session-tool-failure-test', version: '1' })
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA)
      const token = await transaction(pool, (db) => issueSessionCapability(db, session.attempt))
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      )
      // The injected fault: a tool's transaction takes its connection with no callback, which the
      // capability lookup's plain queries do not, so only the tool fails.
      const connect = pool.connect.bind(pool) as (callback?: unknown) => unknown
      vi.spyOn(pool, 'connect').mockImplementation((callback?: unknown) => {
        if (callback === undefined) {
          throw new Error('tool_connection_fault')
        }
        return connect(callback)
      })
      const result = await client.callTool({ name: 'read_inbox', arguments: { after_seq: '0' } })
      vi.restoreAllMocks()

      assert.equal((result.structuredContent as { error?: string }).error, 'tool_failed')
      const failed = log.records.filter((record) => record.event === 'session_tool_failed')
      assert.equal(failed.length, 1)
      assert.equal(failed[0]!.tool, 'read_inbox')
      const completed = () =>
        log.records.filter(
          (record) =>
            record.event === 'tool_request_completed' &&
            record.request_id === failed[0]!.request_id,
        )
      await until('the failed call’s request record', completed, (records) => records.length === 1)
      assert.match(String(failed[0]!.request_id), /^[0-9a-f-]{36}$/)
    } finally {
      await client.close()
      await server.close()
      await fixture.dispose()
    }
  })
})
