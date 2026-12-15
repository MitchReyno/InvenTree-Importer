import { useSystemClock } from '#test/support/clocks.ts'
import { discardLog } from '#/events/log.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { registerAgents } from '#/agents/routes.ts'
import {
  commandLocks,
  pollCodexSignIn,
  readClaudeCredential,
} from './credentials/credential-commands.service.ts'
import type { WorkerCommandAnswer } from './credentials/credential-command-channel.ts'
import type { CredentialCommand } from './shared-vm/credentials/credential-command.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { describe } from 'node:test'

useSystemClock()

describe('credential-routes', () => {
  const config = devConfig({
    INTAKE_ORIGIN: 'http://127.0.0.1:4333',
    INTAKE_CREDENTIAL_REF: 'credential-route-fixture',
    INTAKE_DEV_API_KEY: 'synthetic-only',
  })
  const processing: ProcessingConfig = {
    ...config,
    channelSecret: 'credential-route-channel-secret-0123456789',
    profileId: 'shared-vm-agent/1',
  }
  const host = { host: '127.0.0.1:4333' }
  const revision = '20000000-0000-4000-8000-000000000001'
  const loginId = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const pending: WorkerCommandAnswer = {
    provider: 'codex',
    outcome: 'pending',
    login_id: loginId,
    verification_url: 'https://auth.openai.com/codex/device',
    user_code: 'ABCD-1234',
  }

  /** A pool that fails any use, so a route that reads or writes the database is caught. */
  const noDatabase = {
    connect: async () => {
      throw new Error('database_used')
    },
    query: async () => {
      throw new Error('database_used')
    },
  } as unknown as Pool

  interface Sent {
    command: CredentialCommand
    dispatchKey: string | null
    budgetMs: number
  }

  function server(
    t: TestContext,
    answer: (sent: Sent) => Promise<WorkerCommandAnswer | undefined>,
    profile: ProcessingConfig = processing,
  ) {
    const app = createServer(config, undefined, discardLog())
    const sent: Sent[] = []
    const worker = {
      send: async (command: CredentialCommand, dispatchKey: string | null, budgetMs: number) => {
        // What is left of the request's deadline, to the second: a few milliseconds go before sending.
        const request = { command, dispatchKey, budgetMs: Math.ceil(budgetMs / 1000) * 1000 }
        sent.push(request)
        return answer(request)
      },
    }
    registerAgents(
      app,
      noDatabase,
      profile,
      async () => ({ statuses: undefined, readAt: new Date() }),
      { worker, locks: commandLocks(noDatabase) },
    )
    t.after(() => app.close())
    return { app, sent }
  }

  async function commandHeaders(app: ReturnType<typeof createServer>) {
    const token = (await app.inject({ url: '/api/v1/bootstrap', headers: host })).json().csrf_token
    return { ...host, origin: config.origin, ...clientLevel, 'x-intake-csrf': token }
  }

  test("Claude's revision read is a GET that asks the guest and changes nothing", async (t) => {
    const { app, sent } = server(t, async () => ({
      provider: 'claude',
      outcome: 'read',
      saved: true,
      revision,
      default: { version_id: 'a'.repeat(32), epoch: 'e'.repeat(32), generation: 1 },
    }))
    const read = await app.inject({ url: '/api/v1/agents/credentials/claude', headers: host })
    assert.equal(read.statusCode, 200)
    assert.deepEqual(read.json(), { saved: true, revision })
    assert.deepEqual(sent, [
      { command: { provider: 'claude', action: 'read' }, dispatchKey: null, budgetMs: 15_000 },
    ])
  })

  test('a Codex status poll is a POST with Origin and CSRF, keyed once, and writes no receipt', async (t) => {
    const { app, sent } = server(t, async () => pending)
    const key = randomUUID()
    const body = { idempotency_key: key, login_id: loginId }

    const asGet = await app.inject({
      url: '/api/v1/agents/credentials/codex/status',
      headers: host,
    })
    assert.equal(asGet.statusCode, 404)
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/v1/agents/credentials/codex/status',
      headers: { ...host, origin: config.origin, ...clientLevel },
      payload: body,
    })
    assert.equal(noCsrf.statusCode, 403)
    const headers = await commandHeaders(app)
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/v1/agents/credentials/codex/status',
      headers: { ...headers, origin: 'http://127.0.0.1:9999' },
      payload: body,
    })
    assert.equal(foreign.statusCode, 403)
    assert.equal(sent.length, 0)

    // The database stand-in fails any use, so a 200 here means no receipt was read or written.
    const polled = await app.inject({
      method: 'POST',
      url: '/api/v1/agents/credentials/codex/status',
      headers,
      payload: body,
    })
    assert.equal(polled.statusCode, 200)
    assert.deepEqual(polled.json(), {
      state: 'pending',
      login_id: loginId,
      verification_url: 'https://auth.openai.com/codex/device',
      user_code: 'ABCD-1234',
    })
    assert.deepEqual(sent, [
      {
        command: { provider: 'codex', action: 'status', login_id: loginId },
        dispatchKey: key,
        budgetMs: 90_000,
      },
    ])
  })

  test('a repeated status poll, a busy guest and no answer are each refused, never success', async (t) => {
    const answers: (WorkerCommandAnswer | undefined)[] = [
      { provider: 'codex', outcome: 'already_dispatched' },
      { provider: 'codex', outcome: 'busy' },
      { provider: 'codex', outcome: 'guest_outdated' },
      undefined,
    ]
    const { app } = server(t, async () => answers.shift())
    const headers = await commandHeaders(app)
    const expected = [
      [409, 'credential_command_dispatched'],
      [409, 'credential_busy'],
      [503, 'credential_guest_outdated'],
      [503, 'credential_unavailable'],
    ]
    for (const [status, code] of expected) {
      const refused = await app.inject({
        method: 'POST',
        url: '/api/v1/agents/credentials/codex/status',
        headers,
        payload: { idempotency_key: randomUUID() },
      })
      assert.equal(refused.statusCode, status)
      assert.equal(refused.json().code, code)
    }
  })

  test('a profile without agent sessions refuses at once, asking no worker', async (t) => {
    const { app, sent } = server(t, async () => pending, { ...processing, profileId: undefined })
    const read = await app.inject({ url: '/api/v1/agents/credentials/claude', headers: host })
    assert.equal(read.statusCode, 503)
    assert.equal(read.json().code, 'credential_not_configured')
    assert.equal(sent.length, 0)
  })

  test('a missing or short channel secret refuses at once, so nothing is sealed or sent', async (t) => {
    for (const channelSecret of ['', 'too-short']) {
      const { app, sent } = server(t, async () => pending, { ...processing, channelSecret })
      const saved = await app.inject({
        method: 'POST',
        url: '/api/v1/agents/credentials/claude',
        headers: await commandHeaders(app),
        payload: {
          idempotency_key: randomUUID(),
          action: 'save',
          revision,
          token: 'sk-ant-oat01-unsealed-sentinel-token',
        },
      })
      assert.equal(saved.statusCode, 503)
      assert.equal(saved.json().code, 'credential_not_configured')
      assert.equal(sent.length, 0)
    }
  })

  test('a request whose deadline has passed before sending is refused unsent', async () => {
    const sent: unknown[] = []
    const context = {
      pool: noDatabase,
      config: processing,
      worker: {
        send: async (...args: unknown[]) => {
          sent.push(args)
          return undefined
        },
      },
      locks: commandLocks(noDatabase),
    }
    await assert.rejects(readClaudeCredential(context, performance.now() - 1), {
      code: 'credential_unavailable',
    })
    await assert.rejects(pollCodexSignIn(context, { idempotency_key: randomUUID() }, 0), {
      code: 'credential_unavailable',
    })
    assert.deepEqual(sent, [])
  })

  test('a refused token shape is not echoed, and reaches no worker', async (t) => {
    const { app, sent } = server(t, async () => pending)
    const apiKey = 'sk-ant-api03-not-a-subscription-token-0123456789'
    const refused = await app.inject({
      method: 'POST',
      url: '/api/v1/agents/credentials/claude',
      headers: await commandHeaders(app),
      payload: { idempotency_key: randomUUID(), action: 'save', revision, token: apiKey },
    })
    assert.equal(refused.statusCode, 400)
    assert.ok(!refused.body.includes(apiKey))
    assert.equal(sent.length, 0)
  })

  test(
    'a guest reply slower than the 10 second socket limit still reaches the client',
    { timeout: 40_000 },
    async (t) => {
      const { app } = server(t, async () => {
        await delay(11_500)
        return { provider: 'codex', outcome: 'connected' }
      })
      const headers = await commandHeaders(app)
      await app.listen({ host: '127.0.0.1', port: 0 })
      const address = app.server.address()
      assert.ok(address && typeof address === 'object')
      // `fetch` can't send the configured Host, which the server checks.
      const body = JSON.stringify({ idempotency_key: randomUUID() })
      const response = await new Promise<{ status: number; text: string }>((resolve, reject) => {
        const sending = request(
          {
            host: '127.0.0.1',
            port: address.port,
            method: 'POST',
            path: '/api/v1/agents/credentials/codex/status',
            headers: { ...headers, 'content-type': 'application/json' },
          },
          (incoming) => {
            let text = ''
            incoming.setEncoding('utf8')
            incoming.on('data', (chunk: string) => {
              text += chunk
            })
            incoming.on('end', () => resolve({ status: incoming.statusCode ?? 0, text }))
          },
        )
        sending.on('error', reject)
        sending.end(body)
      })
      assert.equal(response.status, 200)
      assert.deepEqual(JSON.parse(response.text), { state: 'connected' })
    },
  )
})
