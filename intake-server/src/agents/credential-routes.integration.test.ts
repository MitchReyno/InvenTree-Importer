import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from './settings.service.ts'
import { processingFixture } from '#test/support/processing.ts'
import type { Pool } from 'pg'
import { createServer, type ServerTimeouts } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { registerAgents } from '#/agents/routes.ts'
import { commandLocks } from './credentials/credential-commands.service.ts'
import { listHolds, pollCodexHold } from './credentials/credential-holds.service.ts'
import type { WorkerCommandAnswer } from './credentials/credential-command-channel.ts'
import { insertCheckList } from './credentials/check-list.repository.ts'
import type { CredentialCommand } from './shared-vm/credentials/credential-command.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { clientLevel } from '#test/support/client-level.ts'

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
    profileId: 'shared-vm-agent/4',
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
    pool: Pool = noDatabase,
    timeouts?: ServerTimeouts,
  ) {
    const app = createServer(config, undefined, undefined, timeouts)
    const sent: Sent[] = []
    const worker = {
      send: async (command: CredentialCommand, dispatchKey: string | null, budgetMs: number) => {
        // What is left of the request's deadline, to the second: a few milliseconds go before sending.
        const request = { command, dispatchKey, budgetMs: Math.ceil(budgetMs / 1000) * 1000 }
        sent.push(request)
        return answer(request)
      },
    }
    const locks = commandLocks(pool)
    registerAgents(app, pool, profile, async () => ({ statuses: undefined, readAt: new Date() }), {
      worker,
      locks,
    })
    testCleanup(t).after(() => app.close())
    testCleanup(t).after(() => locks.close())
    return { app, sent }
  }

  async function commandHeaders(app: ReturnType<typeof createServer>) {
    const token = (await app.inject({ url: '/api/v1/bootstrap', headers: host })).json().csrf_token
    return { ...host, origin: config.origin, ...clientLevel, 'x-intake-csrf': token }
  }

  test('Check again keeps a token refusal until the same version passes or is replaced', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const provider = 'claude'
    const authentication = 'subscription'
    const version_id = 'a'.repeat(32)
    await fixture.db.pool.query(
      "INSERT INTO agent_credential_observed_default(provider,authentication,version_id,epoch,generation,request_order) VALUES ('claude','subscription',$1,$1,1,1)",
      [version_id],
    )
    await saveAgentSettings(fixture.api.pool, fixture.config, {
      ...singleProvider({
        expected_revision: '0',
        selection: { provider, authentication, model: 'sonnet' },
      }),
      page_save: 1,
    })
    let result: 'accepted' | 'refused' = 'refused'
    const { app } = server(
      t,
      async ({ command }) => {
        // shared-vm/credentials/credential-command.ts checks the named Claude token without promoting it.
        assert.deepEqual(command, { provider, kind: 'token', action: 'recheck', version_id })
        return { provider, outcome: 'rechecked', version_id, result }
      },
      fixture.config,
      fixture.api.pool,
    )
    const headers = await commandHeaders(app)
    const check = async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/agents/providers/claude/check',
        headers,
        payload: { authentication, version_id },
      })
      assert.strictEqual(response.statusCode, 200)
      return (await app.inject({ url: '/api/v1/agents/readiness', headers })).json()
    }
    assert.deepEqual(await check(), {
      state: 'no_provider_can_run',
      reasons: { claude: 'refused', codex: 'off' },
    })
    result = 'accepted'
    assert.deepEqual(await check(), { state: 'ready' })
  })

  test('Check again compares method and version before sending and schedules only that list', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const version_id = 'a'.repeat(32)
    const provider = 'claude'
    const authentication = 'api_key'
    await fixture.db.pool.query(
      `INSERT INTO agent_credential_observed_default
      (provider,authentication,version_id,epoch,generation,request_order)
      VALUES ('claude','api_key',$1,$1,1,1)`,
      [version_id],
    )
    const { app, sent } = server(
      t,
      async ({ command }) => {
        // shared-vm/credentials/api-key.ts rechecks the exact stored ID and retains the result there.
        assert.deepEqual(command, { provider, kind: 'key', action: 'recheck', version_id })
        return {
          provider,
          kind: 'key',
          outcome: 'checked',
          result: 'refused',
          version_id,
          checked_at: new Date().toISOString(),
          saved_at: new Date().toISOString(),
        }
      },
      fixture.config,
      fixture.api.pool,
    )
    const headers = await commandHeaders(app)
    const check = (method: string, id: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/agents/providers/claude/check',
        headers,
        payload: { authentication: method, version_id: id },
      })
    assert.strictEqual((await check('subscription', version_id)).statusCode, 409)
    assert.strictEqual(
      (await check(authentication, 'b'.repeat(32))).json().code,
      'credential_changed',
    )
    assert.strictEqual(sent.length, 0)
    const answer = await check(authentication, version_id)
    assert.strictEqual(answer.statusCode, 200)
    assert.deepEqual(answer.json(), { provider, authentication, version_id, result: 'refused' })
    assert.strictEqual(sent.length, 1)
    const requests = await fixture.db.pool.query(
      'SELECT version_id FROM agent_vm_model_catalog WHERE refresh_requested_at IS NOT NULL',
    )
    assert.deepEqual(requests.rows, [{ version_id }])
  })

  test('readiness ignores a refused API key after a replacement commits during the check', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const first = 'a'.repeat(32)
    const second = 'b'.repeat(32)
    const provider = 'claude'
    const authentication = 'api_key'
    for (const id of [first, second]) {
      await fixture.db.pool.query(
        `INSERT INTO agent_credential_hold
        (version_id,provider,authentication,checked_at,expires_at,checked,state)
        VALUES ($1,'claude','api_key',now(),now()+interval '1 hour','provider','held')`,
        [id],
      )
    }
    const save = (expected_revision: string, hold_id: string) =>
      saveAgentSettings(fixture.api.pool, fixture.config, {
        ...singleProvider({
          expected_revision,
          selection: { provider, authentication, model: 'sonnet' },
        }),
        page_save: 1,
        credentials: { claude: { api_key: { hold_id } } },
      })
    await save('0', first)
    let replace = false
    // shared-vm/credentials/credential-command.ts returns only this version's cached check on key status.
    const { app } = server(
      t,
      async ({ command }) => {
        assert.deepEqual(command, { provider, kind: 'key', action: 'status', version_id: first })
        if (replace) await save('1', second)
        return {
          provider,
          kind: 'key',
          outcome: 'checked',
          result: 'refused',
          version_id: first,
          checked_at: new Date().toISOString(),
          saved_at: new Date().toISOString(),
        }
      },
      fixture.config,
      fixture.api.pool,
    )
    const read = async () =>
      (await app.inject({ url: '/api/v1/agents/readiness', headers: host })).json()
    assert.deepEqual(await read(), {
      state: 'no_provider_can_run',
      reasons: { claude: 'refused', codex: 'off' },
    })
    replace = true
    assert.deepEqual(await read(), { state: 'ready' })
  })

  test('readiness asks again for a refused key whose worker was busy, and does not answer ready', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const version_id = 'a'.repeat(32)
    const provider = 'claude'
    const authentication = 'api_key'
    await fixture.db.pool.query(
      `INSERT INTO agent_credential_hold
      (version_id,provider,authentication,checked_at,expires_at,checked,state)
      VALUES ($1,'claude','api_key',now(),now()+interval '1 hour','provider','held')`,
      [version_id],
    )
    await saveAgentSettings(fixture.api.pool, fixture.config, {
      ...singleProvider({
        expected_revision: '0',
        selection: { provider, authentication, model: 'sonnet' },
      }),
      page_save: 1,
      credentials: { claude: { api_key: { hold_id: version_id } } },
    })
    let asked = 0
    const { app } = server(
      t,
      async ({ command }) => {
        assert.deepEqual(command, { provider, kind: 'key', action: 'status', version_id })
        asked += 1
        // credential-command-channel.ts answers a second command for a provider as busy, unqueued.
        if (asked === 1) {
          return { provider, outcome: 'busy' }
        }
        return {
          provider,
          kind: 'key',
          outcome: 'checked',
          result: 'refused',
          version_id,
          checked_at: new Date().toISOString(),
          saved_at: new Date().toISOString(),
        }
      },
      fixture.config,
      fixture.api.pool,
    )

    const answer = await app.inject({ url: '/api/v1/agents/readiness', headers: host })

    assert.deepEqual(answer.json(), {
      state: 'no_provider_can_run',
      reasons: { claude: 'refused', codex: 'off' },
    })
    assert.strictEqual(asked, 2)
  })

  test('a checked key whose list the worker stored shows that list in its hold and the hold list', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    const version = 'e'.repeat(32)
    const models = [
      {
        id: 'claude-opus-5-5',
        name: 'Opus 5.5',
        older: false,
        default: false,
        efforts: [],
        default_effort: null,
        usable: null,
      },
    ]
    const { app } = server(
      t,
      async () => {
        // The worker stores the list before it replies (`storeCheckList`).
        await insertCheckList(
          fixture.runner.pool,
          { provider: 'claude', authentication: 'api_key' },
          version,
          models,
        )
        return {
          provider: 'claude',
          kind: 'key',
          outcome: 'held',
          checked: 'provider',
          version_id: version,
          model_count: 1,
          checked_at: new Date().toISOString(),
          listed: true,
        }
      },
      fixture.config,
      fixture.api.pool,
    )
    testCleanup(t).after(() => fixture.dispose())
    const headers = await commandHeaders(app)
    const url = '/api/v1/agents/credentials/holds'
    const checked = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: {
        provider: 'claude',
        authentication: 'api_key',
        key: 'sk-ant-api03-disposable-fixture',
        idempotency_key: randomUUID(),
      },
    })
    assert.strictEqual(checked.statusCode, 200)
    assert.deepEqual(checked.json().models, models)
    assert.deepEqual((await app.inject({ url, headers })).json(), { holds: [checked.json()] })
  })

  test('a checked key is held once, replayed without a guest call and released without deletion', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    const version = 'c'.repeat(32)
    const { app, sent } = server(
      t,
      async () => ({
        provider: 'claude',
        kind: 'key',
        outcome: 'held',
        checked: 'provider',
        version_id: version,
        model_count: 7,
        checked_at: new Date().toISOString(),
        listed: false,
      }),
      fixture.config,
      fixture.api.pool,
    )
    testCleanup(t).after(() => fixture.dispose())
    const headers = await commandHeaders(app)
    const url = '/api/v1/agents/credentials/holds'
    const payload = {
      provider: 'claude',
      authentication: 'api_key',
      key: 'sk-ant-api03-disposable-fixture',
      idempotency_key: randomUUID(),
    }
    const check = () => app.inject({ method: 'POST', url, headers, payload })
    const first = await check()
    assert.strictEqual(first.statusCode, 200)
    assert.strictEqual(first.json().hold_id, version)
    assert.strictEqual(first.json().model_count, 7)
    assert.deepEqual((await check()).json(), first.json())
    assert.strictEqual(sent.length, 1)
    const ownerId = (
      await fixture.db.pool.query<{ owner_id: string }>(
        'SELECT owner_id FROM agent_credential_owner',
      )
    ).rows[0]?.owner_id
    assert.deepEqual(sent[0]?.command, {
      provider: 'claude',
      kind: 'key',
      action: 'check',
      key: payload.key,
      owner_id: ownerId,
    })
    const list = await app.inject({ url, headers })
    assert.deepEqual(list.json(), { holds: [first.json()] })
    const stored = await fixture.db.pool.query('SELECT * FROM agent_credential_hold')
    assert.strictEqual(stored.rows.length, 1)
    assert.strictEqual(stored.rows[0].state, 'held')
    assert.ok(!JSON.stringify([first.json(), stored.rows]).includes(payload.key))
    const released = await app.inject({
      method: 'POST',
      url: url + '/release',
      headers,
      payload: { hold_id: version, idempotency_key: randomUUID() },
    })
    assert.strictEqual(released.statusCode, 200)
    assert.strictEqual(
      (await fixture.db.pool.query('SELECT state FROM agent_credential_hold')).rows[0].state,
      'released',
    )
    assert.deepEqual((await app.inject({ url, headers })).json(), { holds: [] })
    assert.strictEqual(sent.length, 1)
  })

  test('checks refuse bad shapes, refusals and outdated guests without recording holds', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    const replies: WorkerCommandAnswer[] = [
      { provider: 'claude', outcome: 'guest_outdated' },
      { provider: 'claude', outcome: 'refused' },
    ]
    const { app, sent } = server(t, async () => replies.shift(), fixture.config, fixture.api.pool)
    testCleanup(t).after(() => fixture.dispose())
    const headers = await commandHeaders(app)
    const url = '/api/v1/agents/credentials/holds'
    const check = (token: string) =>
      app.inject({
        method: 'POST',
        url,
        headers,
        payload: {
          provider: 'claude',
          authentication: 'subscription',
          token,
          idempotency_key: randomUUID(),
        },
      })
    const wrong = await check('sk-ant-api03-wrong-credential-type')
    assert.strictEqual(wrong.statusCode, 400)
    assert.strictEqual(sent.length, 0)
    const token = 'sk-ant-oat01-check-fixture-only'
    for (const [status, code] of [
      [503, 'credential_guest_outdated'],
      [422, 'credential_refused'],
    ]) {
      const answer = await check(token)
      assert.strictEqual(answer.statusCode, status)
      assert.strictEqual(answer.json().code, code)
      assert.ok(!answer.body.includes(token))
    }
    assert.strictEqual(sent.length, 2)
    assert.deepEqual((await fixture.db.pool.query('SELECT * FROM agent_credential_hold')).rows, [])
    assert.deepEqual(
      (
        await fixture.db.pool.query(
          "SELECT * FROM idempotency_record WHERE action='agent_credential'",
        )
      ).rows,
      [],
    )
  })

  test('a fifth check cannot displace a live draft and an expired hold frees capacity', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    let count = 0
    const { app, sent } = server(
      t,
      async () => ({
        provider: 'codex',
        kind: 'key',
        outcome: 'held',
        version_id: String(++count).padStart(32, '0'),
        checked: 'provider',
        checked_at: new Date().toISOString(),
        model_count: 2,
        listed: false,
      }),
      fixture.config,
      fixture.api.pool,
    )
    testCleanup(t).after(() => fixture.dispose())
    const headers = await commandHeaders(app)
    const url = '/api/v1/agents/credentials/holds'
    const check = (idempotency_key: string, key = 'sk-proj-disposable-key') =>
      app.inject({
        method: 'POST',
        url,
        headers,
        payload: {
          provider: 'codex',
          authentication: 'api_key',
          key,
          idempotency_key,
        },
      })
    const firstKey = randomUUID()
    const first = await check(firstKey)
    assert.strictEqual(first.statusCode, 200)
    for (let i = 1; i < 4; i++) {
      assert.strictEqual((await check(randomUUID())).statusCode, 200)
    }
    assert.deepEqual((await check(firstKey)).json(), first.json())
    assert.strictEqual(
      (await check(firstKey, 'sk-proj-different-key')).json().code,
      'payload_conflict',
    )
    assert.strictEqual((await check(randomUUID())).json().code, 'credential_hold_limit')
    assert.strictEqual(sent.length, 4)
    await fixture.db.pool.query(
      "UPDATE agent_credential_hold SET checked_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE version_id=$1",
      [first.json().hold_id],
    )
    assert.strictEqual((await check(randomUUID())).statusCode, 200)
    const list = (await app.inject({ url, headers })).json()
    assert.strictEqual(list.holds.length, 4)
    assert.ok(!JSON.stringify(list).includes(first.json().hold_id))
    assert.strictEqual(sent.length, 5)
  })

  test('Codex completion reuses one hold across polls and never retains a device code', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    const version = 'd'.repeat(32)
    const completed: WorkerCommandAnswer = {
      provider: 'codex',
      outcome: 'held',
      version_id: version,
    }
    // shared-vm/credentials/codex-login.ts keeps completion until its deadline. Another poll
    // can return that ID after this page has released the credential.
    const replies = [pending, pending, completed, completed, completed]
    const { app, sent } = server(t, async () => replies.shift(), fixture.config, fixture.api.pool)
    testCleanup(t).after(() => fixture.dispose())
    const headers = await commandHeaders(app)
    const url = '/api/v1/agents/credentials/holds/codex'
    const startKey = randomUUID()
    const start = () =>
      app.inject({
        method: 'POST',
        url,
        headers,
        payload: { action: 'start', idempotency_key: startKey },
      })
    const started = await start()
    assert.deepEqual(started.json(), {
      state: 'pending',
      login_id: loginId,
      verification_url: pending.verification_url,
    })
    assert.deepEqual((await start()).json(), started.json())
    const poll = () =>
      app.inject({
        method: 'POST',
        url: url + '/status',
        headers,
        payload: { login_id: loginId, idempotency_key: randomUUID() },
      })
    assert.strictEqual((await poll()).json().user_code, pending.user_code)
    const held = (await poll()).json()
    assert.strictEqual(held.state, 'held')
    assert.strictEqual(held.hold.hold_id, version)
    assert.strictEqual(held.hold.authentication, 'subscription')
    assert.deepEqual((await poll()).json(), held)
    assert.deepEqual(
      sent.map((s) => s.command.action),
      ['start_sign_in_hold', 'poll_sign_in_hold', 'poll_sign_in_hold', 'poll_sign_in_hold'],
    )
    const receipts = await fixture.db.pool.query(
      "SELECT response_bytes FROM idempotency_record WHERE action='agent_credential'",
    )
    assert.strictEqual(receipts.rows.length, 1)
    assert.ok(!receipts.rows[0].response_bytes.toString().includes(pending.user_code))
    assert.strictEqual(
      (await fixture.db.pool.query('SELECT * FROM agent_credential_hold')).rows.length,
      1,
    )
    await fixture.db.pool.query(`INSERT INTO agent_credential_hold
      (version_id,provider,authentication,checked_at,expires_at,checked,state)
      SELECT repeat(n::text,32),'codex','subscription',now(),now()+interval '1 hour','provider','held'
      FROM generate_series(1,3) AS n`)
    assert.deepEqual((await start()).json(), started.json())
    const fifth = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { action: 'start', idempotency_key: randomUUID() },
    })
    assert.strictEqual(fifth.json().code, 'credential_hold_limit')
    assert.strictEqual(sent.length, 4)
    const release = await app.inject({
      method: 'POST',
      url: '/api/v1/agents/credentials/holds/release',
      headers,
      payload: { hold_id: version, idempotency_key: randomUUID() },
    })
    assert.strictEqual(release.statusCode, 200)
    assert.strictEqual((await poll()).json().code, 'credential_hold_unavailable')
  })

  test('the immediate credential routes are gone, and a request to one asks no worker', async (t) => {
    const { app, sent } = server(t, async () => pending)
    const headers = await commandHeaders(app)
    const key = randomUUID()
    const removed = [
      { method: 'GET', url: '/api/v1/agents/credentials/claude' },
      {
        method: 'POST',
        url: '/api/v1/agents/credentials/claude',
        payload: { idempotency_key: key, action: 'remove', revision },
      },
      {
        method: 'POST',
        url: '/api/v1/agents/credentials/codex',
        payload: { idempotency_key: key, action: 'disconnect' },
      },
      {
        method: 'POST',
        url: '/api/v1/agents/credentials/codex/status',
        payload: { idempotency_key: key },
      },
    ] as const
    for (const request of removed) {
      const answer = await app.inject({ ...request, headers })
      assert.strictEqual(answer.statusCode, 404, `${request.method} ${request.url}`)
    }
    assert.strictEqual(sent.length, 0)

    // The hold routes beside them still answer: this one refuses for its failing database.
    const kept = await app.inject({ url: '/api/v1/agents/credentials/holds', headers })
    assert.strictEqual(kept.statusCode, 503)
  })

  test('a hold poll is a POST with Origin and CSRF, keyed once, and keeps no device code', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const { app, sent } = server(t, async () => pending, fixture.config, fixture.api.pool)
    const url = '/api/v1/agents/credentials/holds/codex/status'
    const key = randomUUID()
    const body = { idempotency_key: key, login_id: loginId }

    const asGet = await app.inject({ url, headers: host })
    assert.strictEqual(asGet.statusCode, 404)
    const noCsrf = await app.inject({
      method: 'POST',
      url,
      headers: { ...host, origin: config.origin, ...clientLevel },
      payload: body,
    })
    assert.strictEqual(noCsrf.statusCode, 403)
    const headers = await commandHeaders(app)
    const foreign = await app.inject({
      method: 'POST',
      url,
      headers: { ...headers, origin: 'http://127.0.0.1:9999' },
      payload: body,
    })
    assert.strictEqual(foreign.statusCode, 403)
    assert.strictEqual(sent.length, 0)

    const polled = await app.inject({ method: 'POST', url, headers, payload: body })
    assert.strictEqual(polled.statusCode, 200)
    assert.deepEqual(polled.json(), {
      state: 'pending',
      login_id: loginId,
      verification_url: 'https://auth.openai.com/codex/device',
      user_code: 'ABCD-1234',
    })
    assert.strictEqual(sent.length, 1)
    assert.strictEqual(sent[0].command.action, 'poll_sign_in_hold')
    assert.strictEqual(sent[0].dispatchKey, key)
    assert.strictEqual(sent[0].budgetMs, 87_000)
    const receipts = await fixture.db.pool.query(
      "SELECT 1 FROM idempotency_record WHERE action='agent_credential'",
    )
    assert.strictEqual(receipts.rowCount, 0)
  })

  test('a repeated hold poll, a busy guest and no answer are each refused, never success', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const answers: (WorkerCommandAnswer | undefined)[] = [
      { provider: 'codex', outcome: 'already_dispatched' },
      { provider: 'codex', outcome: 'busy' },
      { provider: 'codex', outcome: 'guest_outdated' },
      undefined,
    ]
    const { app } = server(t, async () => answers.shift(), fixture.config, fixture.api.pool)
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
        url: '/api/v1/agents/credentials/holds/codex/status',
        headers,
        payload: { idempotency_key: randomUUID(), login_id: loginId },
      })
      assert.strictEqual(refused.statusCode, status)
      assert.strictEqual(refused.json().code, code)
    }
  })

  test('a missing or short channel secret refuses at once, so nothing is sealed or sent', async (t) => {
    for (const channelSecret of ['', 'too-short']) {
      const { app, sent } = server(t, async () => pending, { ...processing, channelSecret })
      const checked = await app.inject({
        method: 'POST',
        url: '/api/v1/agents/credentials/holds',
        headers: await commandHeaders(app),
        payload: {
          idempotency_key: randomUUID(),
          provider: 'claude',
          authentication: 'subscription',
          token: 'sk-ant-oat01-unsealed-sentinel-token',
        },
      })
      assert.strictEqual(checked.statusCode, 503)
      assert.strictEqual(checked.json().code, 'credential_not_configured')
      assert.strictEqual(sent.length, 0)
    }
  })

  test('the settings route refuses a save not marked as a whole page, and takes the marked one', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const { app } = server(t, async () => undefined, fixture.config, fixture.api.pool)
    const headers = await commandHeaders(app)
    const marked = singleProvider({
      expected_revision: '0',
      selection: { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
    })
    const { page_save: _page, ...unmarked } = marked
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: '/api/v1/agent-settings', headers, payload })
    assert.strictEqual((await put(unmarked)).statusCode, 400)
    assert.strictEqual((await fixture.db.pool.query('SELECT 1 FROM agent_settings')).rowCount, 0)
    const saved = await put(marked)
    assert.strictEqual(saved.statusCode, 200)
    assert.strictEqual(saved.json().revision, '1')
  })

  test('the settings route puts a held credential in use with the page it saves', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const { app } = server(t, async () => undefined, fixture.config, fixture.api.pool)
    const headers = await commandHeaders(app)
    const held = 'd'.repeat(32)
    await fixture.db.pool.query(
      `INSERT INTO agent_credential_hold
      (version_id,provider,authentication,checked_at,expires_at,checked,state)
      VALUES ($1,'claude','subscription',now(),now()+interval '1 hour','provider','held')`,
      [held],
    )
    const page = (expected_revision: string, hold_id: string) => ({
      ...singleProvider({
        expected_revision,
        selection: { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
      }),
      credentials: { claude: { subscription: { hold_id } } },
    })
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: '/api/v1/agent-settings', headers, payload })

    const unknown = await put(page('0', 'e'.repeat(32)))
    assert.equal(unknown.statusCode, 422)
    assert.deepEqual(unknown.json().problems, [
      { field: 'credentials.claude.subscription', code: 'invalid_hold' },
    ])
    assert.equal((await fixture.db.pool.query('SELECT 1 FROM agent_settings')).rowCount, 0)

    const saved = await put(page('0', held))
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.json().revision, '1')
    const inUse = await fixture.db.pool.query(
      "SELECT version_id FROM agent_credential_in_use WHERE provider='claude' AND authentication='subscription'",
    )
    assert.deepEqual(inUse.rows, [{ version_id: held }])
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
    await expect(listHolds(context, performance.now() - 1)).rejects.toMatchObject({
      code: 'credential_unavailable',
    })
    await expect(
      pollCodexHold(context, { idempotency_key: randomUUID(), login_id: loginId }, 0),
    ).rejects.toMatchObject({
      code: 'credential_unavailable',
    })
    assert.deepEqual(sent, [])
  })

  test(
    'a guest reply slower than the 10 second socket limit still reaches the client',
    { timeout: 40_000 },
    async (t) => {
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
      testCleanup(t).after(() => fixture.dispose())
      const { app } = server(
        t,
        async () => {
          await delay(1_500)
          return { provider: 'codex', outcome: 'denied' }
        },
        fixture.config,
        fixture.api.pool,
        { requestTimeout: 1_000, connectionTimeout: 1_000 },
      )
      const headers = await commandHeaders(app)
      await app.listen({ host: '127.0.0.1', port: 0 })
      const address = app.server.address()
      assert.ok(address && typeof address === 'object')
      // `fetch` can't send the configured Host, which the server checks.
      const body = JSON.stringify({ idempotency_key: randomUUID(), login_id: loginId })
      const response = await new Promise<{ status: number; text: string }>((resolve, reject) => {
        const sending = request(
          {
            host: '127.0.0.1',
            port: address.port,
            method: 'POST',
            path: '/api/v1/agents/credentials/holds/codex/status',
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
      assert.strictEqual(response.status, 200)
      assert.deepEqual(JSON.parse(response.text), { state: 'denied' })
    },
  )
})
