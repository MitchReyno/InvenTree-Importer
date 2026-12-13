import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { schemas } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { describe } from 'node:test'

describe('session-tool-refusal', () => {
  // The Ajv copy the contracts package compiles with, reached from that package.
  const Ajv2020 = createRequire(import.meta.resolve('@invimport/contracts'))('ajv/dist/2020')
    .default as { prototype: { compile: (schema: unknown) => unknown } }

  test('a rejected tool argument lists its issues only once the call holds no connection', async () => {
    const fixture = await processingFixture()
    const pool = fixture.runner.pool
    const server = await startSessionToolServer({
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
})
