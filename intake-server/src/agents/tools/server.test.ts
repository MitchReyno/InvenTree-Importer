import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { createConnection, type Socket } from 'node:net'
import { deferred, testCleanup } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { startSessionToolServer, trackUnusedSockets } from '#/agents/tools/server.ts'
import { stageLeadInputFixture } from '#test/support/processing-input.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { sha256 } from '#/db/authority.ts'
import { captureLogs } from '#test/support/logs.ts'
import { groupedLots, sessionPrincipal } from '#test/support/session-principals.ts'
import type { SessionPrincipal } from '#/agents/tools/capability.service.ts'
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

  const post = (
    url: string,
    headers: Record<string, string> = {},
    method = 'tools/list',
    params?: object,
  ) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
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

  /** A server holding one Examine lead session, which ends after `lookups` capability lookups. */
  async function leadServer(
    t: TestContext,
    profileId: 'native-agent/3' | 'shared-vm-agent/4',
    lookups = Infinity,
  ) {
    const manifest = stageLeadInputFixture(
      { provider: 'codex', authentication: 'subscription', model: 'fixture-model' },
      profileId,
    )
    const sealed = Buffer.from(canonicalMedia(manifest))
    const job = randomUUID()
    const session = {
      attemptId: randomUUID(),
      lineageId: job,
      jobId: job,
      batchId: manifest.batch_id,
      subjectId: null,
      stage: 'examine' as SessionPrincipal['stage'],
      profileId,
      commandId: randomUUID(),
      inputId: randomUUID(),
      inputBytes: sealed,
      inputDigest: sha256(sealed),
    }
    return sessionServer(t, session, lookups)
  }

  type SessionRow = Pick<
    SessionPrincipal,
    | 'attemptId'
    | 'lineageId'
    | 'jobId'
    | 'batchId'
    | 'subjectId'
    | 'stage'
    | 'profileId'
    | 'commandId'
    | 'inputId'
    | 'inputBytes'
    | 'inputDigest'
    | 'group'
    | 'lots'
  >

  /** A server holding one session, which ends after `lookups` capability lookups. */
  async function sessionServer(t: TestContext, session: SessionRow, lookups = Infinity) {
    // In the order `selectCapabilitySession` selects them.
    const row = [
      session.attemptId,
      session.lineageId,
      session.jobId,
      session.batchId,
      session.subjectId,
      session.stage,
      session.profileId,
      session.commandId,
      session.inputId,
      session.inputBytes,
      session.inputDigest,
    ]
    const { group, lots = [] } = session
    let looked = 0
    const { pool, unknown } = fakePool([
      { match: '"capability_sha256" =', reply: () => (looked++ < lookups ? [row] : []) },
      {
        match: 'lots_per_session',
        reply: () =>
          group
            ? [
                {
                  attempt_id: session.attemptId,
                  lineage_id: group.lineageId,
                  stage: group.stage,
                  lots_per_session: group.lotsPerSession,
                },
              ]
            : [],
      },
      {
        match: 'processing_attempt_lot m',
        reply: () =>
          lots.map((lot) => ({
            job_id: lot.jobId,
            lot_id: lot.lotId,
            input_id: lot.inputId,
            manifest_bytes: lot.inputBytes,
            manifest_digest: lot.inputDigest,
          })),
      },
      { match: /^(BEGIN|ROLLBACK|COMMIT)/i, reply: () => [] },
    ])
    const server = await startSessionToolServer({
      pool,
      config: {} as ProcessingConfig,
      statusIntervalMs: 0,
    })
    testCleanup(t).after(() => server.close())
    const send = (method: string, params?: object) =>
      post(server.url, { authorization: `Bearer ${token}` }, method, params)
    const call = async (method: string, params?: object) => {
      const response = await send(method, params)
      return ((await response.json()) as { result: Record<string, unknown> }).result
    }
    return { send, call, unknown }
  }

  test('only a session with web access is told how to cite a web page', async (t) => {
    const offered = async (profileId: 'native-agent/3' | 'shared-vm-agent/4') => {
      const { call, unknown } = await leadServer(t, profileId)
      const { tools } = (await call('tools/list')) as {
        tools: { name: string; description: string }[]
      }
      assert.deepEqual(unknown, [])
      return tools.find((tool) => tool.name === 'propose')!.description
    }
    const host = await offered('native-agent/3')
    assert.notMatch(host, /web[_ ]page/)
    assert.include(host, 'may carry no web address')
    assert.include(await offered('shared-vm-agent/4'), 'web_page')
  })

  test('a lot group is told to acknowledge its inbox by token, any other session by sequence', async (t) => {
    const { group, lot } = groupedLots()
    const readInbox = async (session: SessionRow) => {
      const { call, unknown } = await sessionServer(t, session)
      const { tools } = (await call('tools/list')) as {
        tools: { name: string; description: string; inputSchema: { properties: object } }[]
      }
      assert.deepEqual(unknown, [])
      const tool = tools.find((each) => each.name === 'read_inbox')!
      assert.hasAllKeys(tool.inputSchema.properties, ['after_seq', 'read_token'])
      return tool.description
    }
    const grouped = await readInbox(group)
    assert.include(grouped, 'Pass the read_token your last read_inbox returned')
    assert.notInclude(grouped, 'acknowledges every item up to it')
    const lead = sessionPrincipal({ stage: 'examine' })
    for (const session of [lead, lot]) {
      const alone = await readInbox(session)
      assert.include(alone, 'Passing a sequence acknowledges every item up to it')
      assert.notInclude(alone, 'read_token')
    }
  })

  // The Codex item policy (session/codex-items.ts) allows its resource listings because of this.
  test('resource listings are answered as an unknown method, and the session carries on', async (t) => {
    for (const profileId of ['native-agent/3', 'shared-vm-agent/4'] as const) {
      const { send, call, unknown } = await leadServer(t, profileId)
      for (const method of ['resources/list', 'resources/templates/list']) {
        const response = await send(method, {})
        assert.strictEqual(response.status, 200, method)
        assert.deepEqual(await response.json(), {
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32601, message: 'Method not found' },
        })
      }
      assert.isNotEmpty((await call('tools/list')).tools)
      assert.deepEqual(unknown, [])
    }
  })

  test('a host session that ends before its tool runs is refused, not failed', async (t) => {
    const { call, unknown } = await leadServer(t, 'native-agent/3', 1)
    const reply = await call('tools/call', { name: 'read_guide', arguments: {} })
    assert.include(JSON.stringify(reply), 'capability_refused')
    assert.deepEqual(unknown, [])
  })

  async function listenHttp(t: TestContext, server: Server) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    testCleanup(t).after(
      () =>
        new Promise<void>((resolve) => {
          if (!server.listening) {
            resolve()
            return
          }
          server.close(() => {
            resolve()
          })
          server.closeAllConnections()
        }),
    )
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('http_server_unbound')
    }
    return address.port
  }

  async function raceWithDeadline<T>(promise: Promise<T>, ms: number): Promise<T | 'timed_out'> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<'timed_out'>((resolve) => {
          timer = setTimeout(() => {
            resolve('timed_out')
          }, ms)
        }),
      ])
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    }
  }

  test('close destroys an unused socket that never sent a request without waiting for the peer', async (t) => {
    const { server } = await failingServer(t)
    let socket: Socket | undefined
    testCleanup(t).after(async () => {
      socket?.destroy()
      await server.close()
    })
    const { hostname, port } = new URL(server.url)
    socket = createConnection({ host: hostname, port: Number(port) })
    const unused = socket
    await new Promise<void>((resolve, reject) => {
      unused.once('connect', resolve)
      unused.once('error', reject)
    })
    // A subsequent HTTP request over a fresh connection guarantees the server has drained the
    // listen accept queue containing the unused socket before close() runs.
    const probe = await post(server.url, { connection: 'close' })
    assert.strictEqual(probe.status, 401)
    await probe.text()
    const peerClosed = new Promise<void>((resolve) => {
      unused.once('close', resolve)
    })
    const closing = server.close()
    const closeResult = await raceWithDeadline(
      closing.then(() => 'closed' as const),
      2500,
    )
    if (closeResult === 'timed_out') {
      unused.destroy()
      await closing
    }
    assert.strictEqual(closeResult, 'closed', 'close should not wait on a zero-request socket')
    await peerClosed
  })

  test('trackUnusedSockets preserves a socket with partially received HTTP bytes before request fires', async (t) => {
    let requestsSeen = 0
    const requestHandled = deferred<void>()
    const httpServer = createServer((_req, res) => {
      requestsSeen += 1
      res.writeHead(200, { connection: 'close', 'content-length': '2' }).end('ok')
      requestHandled.resolve()
    })
    const destroyUnused = trackUnusedSockets(httpServer)
    const port = await listenHttp(t, httpServer)
    const accepted = deferred<Socket>()
    httpServer.once('connection', (serverSocket) => {
      accepted.resolve(serverSocket)
    })
    const client = createConnection({ host: '127.0.0.1', port })
    testCleanup(t).after(() => {
      client.destroy()
    })
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve)
      client.once('error', reject)
    })
    const serverSocket = await accepted.promise
    const bytesReceived = deferred<void>()
    serverSocket.once('data', () => {
      bytesReceived.resolve()
    })
    client.write('POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\n')
    await bytesReceived.promise
    assert.ok(serverSocket.bytesRead > 0, 'server has received partial request bytes')
    assert.strictEqual(requestsSeen, 0, 'HTTP request event has not fired yet')

    destroyUnused()
    const closing = new Promise<void>((resolve, reject) => {
      httpServer.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve()
      })
    })
    assert.strictEqual(
      serverSocket.destroyed,
      false,
      'a socket with partial request bytes must not be destroyed before the request completes',
    )

    const responseText = new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []
      client.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      client.once('end', () => {
        resolve(Buffer.concat(chunks).toString('utf8'))
      })
      client.once('error', reject)
    })
    client.write('Connection: close\r\n\r\n')
    await requestHandled.promise
    const rawResponse = await responseText
    assert.match(rawResponse, /^HTTP\/1\.1 200 OK/)
    assert.match(rawResponse, /\r\n\r\nok$/)
    assert.strictEqual(
      await raceWithDeadline(
        closing.then(() => 'closed' as const),
        2500,
      ),
      'closed',
    )
  })

  test('trackUnusedSockets destroys an accepted zero-byte socket immediately on shutdown', async (t) => {
    const httpServer = createServer((_req, res) => {
      res.writeHead(200, { connection: 'close', 'content-length': '2' }).end('ok')
    })
    const destroyUnused = trackUnusedSockets(httpServer)
    const port = await listenHttp(t, httpServer)
    const accepted = deferred<Socket>()
    httpServer.once('connection', (serverSocket) => {
      accepted.resolve(serverSocket)
    })
    const client = createConnection({ host: '127.0.0.1', port })
    testCleanup(t).after(() => {
      client.destroy()
    })
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve)
      client.once('error', reject)
    })
    const serverSocket = await accepted.promise
    assert.strictEqual(serverSocket.bytesRead, 0)

    const peerClosed = new Promise<void>((resolve) => {
      client.once('close', resolve)
    })
    destroyUnused()
    const closing = new Promise<void>((resolve, reject) => {
      httpServer.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve()
      })
    })
    const closeResult = await raceWithDeadline(
      closing.then(() => 'closed' as const),
      2500,
    )
    if (closeResult === 'timed_out') {
      client.destroy()
      await closing
    }
    assert.strictEqual(closeResult, 'closed')
    assert.strictEqual(serverSocket.destroyed, true)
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
    await new Promise<void>((resolve) => {
      setImmediate(resolve)
    })
    await new Promise<void>((resolve) => {
      setImmediate(resolve)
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
