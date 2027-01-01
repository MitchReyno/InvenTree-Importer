import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { processingFixture } from '#test/support/processing.ts'
import { database } from '#/db/database.ts'
import { ProcessingError } from '#/processing/model.ts'
import { serveProviderStatusRequests } from './providers/provider-status-channel.ts'
import {
  COMMAND_REPLY_CHANNEL,
  COMMAND_REQUEST_CHANNEL,
  credentialCommandClient,
  credentialCommandServer,
  type CommandRunner,
  type WorkerCommandAnswer,
} from './credentials/credential-command-channel.ts'
import {
  commandDeadline,
  commandLocks,
  type CredentialCommandContext,
} from './credentials/credential-commands.service.ts'
import {
  checkCredential,
  codexHoldCommand,
  pollCodexHold,
} from './credentials/credential-holds.service.ts'
import { askKeyStatus } from './credentials/key-status-ask.ts'
import type { CredentialCommand } from './shared-vm/credentials/credential-command.ts'
import type { BridgeProviderStatuses } from '#/agents/shared-vm/coordinator.ts'

useSystemClock()

describe('credential-commands', () => {
  const token = 'sk-ant-oat01-pg-credential-sentinel-token'
  const loginId = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const device = {
    login_id: loginId,
    verification_url: 'https://auth.openai.com/codex/device',
    user_code: 'WXYZ-9876',
  }

  /**
   * A fixture whose cleanups run in reverse order of registration, before it is disposed, so each
   * connection a test checked out is returned before its pool closes.
   */
  async function fixtureFor(t: TestContext) {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    const cleanups: (() => Promise<void>)[] = []
    testCleanup(t).after(async () => {
      try {
        for (const cleanup of cleanups.reverse()) {
          await cleanup()
        }
      } finally {
        await fixture.dispose()
      }
    })
    return Object.assign(fixture, {
      defer: (cleanup: () => Promise<void>) => {
        cleanups.push(cleanup)
      },
    })
  }

  type Fixture = Awaited<ReturnType<typeof fixtureFor>>

  /** A guest stand-in that starts a sign-in for each `start_sign_in_hold` it is sent. */
  function guestSignIns() {
    const state = { started: 0 }
    const run = async (command: CredentialCommand): Promise<WorkerCommandAnswer> => {
      if (command.provider === 'codex' && command.action === 'start_sign_in_hold') {
        state.started += 1
        return { provider: 'codex', outcome: 'pending', ...device }
      }
      return { provider: command.provider, outcome: 'unavailable' }
    }
    return { state, run }
  }

  const startBody = () => ({ idempotency_key: randomUUID(), action: 'start' as const })

  const startSignIn = (
    context: CredentialCommandContext,
    body: ReturnType<typeof startBody>,
    deadline = commandDeadline('codex'),
  ) => codexHoldCommand(context, body, deadline)

  /**
   * The API and a session worker on the fixture's database, with `bridge` standing in for the VM.
   * The API's pools are its own, inside the fixture role's limit; no web app runs.
   */
  async function stack(fixture: Fixture, bridge: CommandRunner) {
    const guestCalls: CredentialCommand[] = []
    const http = database(fixture.api.url, 1)
    const replies = database(fixture.api.url, 1)
    const locks = database(fixture.api.url, 1)
    const worker = credentialCommandServer(
      fixture.runner.pool,
      fixture.config,
      async (command, budgetMs) => {
        guestCalls.push(command)
        return bridge(command, budgetMs)
      },
    )
    const listener = serveProviderStatusRequests(
      fixture.runner.pool,
      fixture.config,
      async (): Promise<BridgeProviderStatuses> => {
        throw new Error('status_not_used')
      },
      { [COMMAND_REQUEST_CHANNEL]: worker.receive },
    )
    const client = credentialCommandClient(replies.pool, http.pool, fixture.config)
    const context: CredentialCommandContext = {
      pool: http.pool,
      config: fixture.config,
      worker: client,
      locks: commandLocks(locks.pool),
    }
    fixture.defer(async () => {
      await client.close()
      await context.locks.close()
      await listener.close()
      await worker.close()
      await Promise.all([http.close(), replies.close(), locks.close()])
    })
    // The worker's listener is up before the first command.
    await delay(200)
    return { context, guestCalls, client }
  }

  /** Listens on `channel` as another database role would, keeping every payload seen. */
  async function eavesdrop(fixture: Fixture, channel: string) {
    const client = await fixture.db.pool.connect()
    const payloads: string[] = []
    client.on('notification', (message) => payloads.push(message.payload ?? ''))
    await client.query(`LISTEN ${channel}`)
    fixture.defer(async () => {
      await client.query(`UNLISTEN ${channel}`).catch(() => {})
      client.release()
    })
    return payloads
  }

  async function receipts(fixture: Fixture) {
    const result = await fixture.db.pool.query<{
      resource_key: string
      semantic_bytes: Buffer
      response_bytes: Buffer
    }>(
      `SELECT resource_key, semantic_bytes, response_bytes
       FROM idempotency_record
      WHERE action = 'agent_credential'`,
    )
    return result.rows.map((row) => ({
      provider: row.resource_key,
      semantic: row.semantic_bytes.toString('utf8'),
      response: row.response_bytes.toString('utf8'),
    }))
  }

  async function refusal(promise: Promise<unknown>) {
    try {
      await promise
    } catch (error) {
      assert.ok(error instanceof ProcessingError, String(error))
      return error.code
    }
    return assert.fail('expected a refusal')
  }

  test('a key status asked while the worker runs another command for the provider is asked again', async (t) => {
    const fixture = await fixtureFor(t)
    const version_id = 'a'.repeat(32)
    let release!: () => void
    const listed = new Promise<void>((resolve) => {
      release = resolve
    })
    const { context, guestCalls } = await stack(fixture, async (command) => {
      if ('kind' in command && command.kind === 'key' && command.action === 'status') {
        return {
          provider: command.provider,
          kind: 'key',
          outcome: 'checked',
          version_id: command.version_id,
          result: 'refused',
          checked_at: '2026-12-18T00:00:00.000Z',
          saved_at: '2026-12-17T00:00:00.000Z',
        }
      }
      await listed
      return { provider: command.provider, outcome: 'unavailable' }
    })

    const listing = context.worker.send(
      { provider: 'claude', kind: 'key', action: 'list' },
      null,
      5000,
    )
    let busyAnswers = 0
    const counted: typeof context.worker = {
      send: async (...sent) => {
        const answer = await context.worker.send(...sent)
        busyAnswers += answer?.outcome === 'busy' ? 1 : 0
        return answer
      },
    }
    let asking: ReturnType<typeof askKeyStatus> | undefined
    try {
      const enteredBy = performance.now() + 3000
      while (guestCalls.length === 0 && performance.now() < enteredBy) {
        await delay(20)
      }
      assert.strictEqual(guestCalls.length, 1)
      asking = askKeyStatus(counted, 'claude', version_id)
      // The worker has refused the status as busy before the slot is freed.
      const waitUntil = performance.now() + 1500
      while (busyAnswers === 0 && performance.now() < waitUntil) {
        await delay(20)
      }
      assert.ok(busyAnswers > 0)
      assert.strictEqual(guestCalls.length, 1)
      release()

      const answer = await asking
      assert.strictEqual(answer?.outcome, 'checked')
      assert.deepStrictEqual(guestCalls.at(-1), {
        provider: 'claude',
        kind: 'key',
        action: 'status',
        version_id,
      })
    } finally {
      release()
      await Promise.allSettled([listing, asking])
    }
  })

  test('a stalled receipt checkout cannot outlive the route or write a late receipt', async (t) => {
    const fixture = await fixtureFor(t)
    const guest = guestSignIns()
    const { context } = await stack(fixture, guest.run)
    const body = startBody()
    // Block the lookup before sending, then block a separate checkout after acknowledgement.
    const occupied = await context.pool.connect()
    try {
      assert.strictEqual(
        await refusal(startSignIn(context, body, performance.now() + 150)),
        'credential_unavailable',
      )
    } finally {
      occupied.release()
    }
    assert.strictEqual(guest.state.started, 0)
    let release = () => {}
    const blocked = {
      ...context,
      worker: {
        send: async (command: CredentialCommand) => {
          const answer = await guest.run(command)
          const client = await context.pool.connect()
          release = () => client.release()
          return answer
        },
      },
    }
    try {
      assert.strictEqual(
        await refusal(startSignIn(blocked, body, performance.now() + 3400)),
        'credential_outcome_unknown',
      )
    } finally {
      release()
    }
    assert.strictEqual(guest.state.started, 1)
    await context.pool.query('SELECT 1')
    assert.deepEqual(await receipts(fixture), [])
  })

  test('a blocked receipt insert is abandoned after acknowledgement', async (t) => {
    const fixture = await fixtureFor(t)
    const guest = guestSignIns()
    const { context, guestCalls } = await stack(fixture, guest.run)
    const body = startBody()
    // SHARE allows the replay lookup and blocks INSERT. Keep it until the route answers.
    const blocker = await fixture.db.pool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE idempotency_record IN SHARE MODE')
      const deadline = performance.now() + 3500
      assert.strictEqual(
        await refusal(startSignIn(context, body, deadline)),
        'credential_outcome_unknown',
      )
      assert.ok(performance.now() < deadline + 1000, 'answered before the 5 s statement timeout')
    } finally {
      await blocker.query('ROLLBACK')
      blocker.release()
    }
    assert.strictEqual(guestCalls.length, 1)
    assert.strictEqual(guest.state.started, 1)
    // A conflicting lock waits for the abandoned transaction to finish before inspecting rows.
    const fence = await fixture.db.pool.connect()
    try {
      await fence.query('BEGIN')
      await fence.query('LOCK TABLE idempotency_record IN SHARE MODE')
      assert.deepEqual(await receipts(fixture), [])
    } finally {
      await fence.query('ROLLBACK')
      fence.release()
    }
  })

  test(
    'a checked token keeps a receipt with a digest and no token, and its replay does not reach the guest',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const requests = await eavesdrop(fixture, COMMAND_REQUEST_CHANNEL)
      const replies = await eavesdrop(fixture, COMMAND_REPLY_CHANNEL)
      const version = 'c'.repeat(32)
      const { context, guestCalls } = await stack(fixture, async (command) => {
        if (command.provider === 'claude' && command.action === 'check') {
          return {
            provider: 'claude',
            outcome: 'held',
            version_id: version,
            model_count: 7,
            checked: 'provider',
            listed: false,
          }
        }
        return { provider: command.provider, outcome: 'unavailable' }
      })
      const body = {
        idempotency_key: randomUUID(),
        provider: 'claude' as const,
        authentication: 'subscription' as const,
        token,
      }
      const check = (input: typeof body) =>
        checkCredential(context, input, commandDeadline('claude'))

      const held = await check(body)
      assert.strictEqual(held.hold_id, version)
      assert.deepEqual(guestCalls.length, 1)
      assert.ok('token' in guestCalls[0] && guestCalls[0].token === token)

      const kept = await receipts(fixture)
      assert.strictEqual(kept.length, 1)
      assert.ok(!kept[0].semantic.includes(token))
      assert.ok(!kept[0].response.includes(token))
      assert.match(kept[0].semantic, /"digest":"[0-9a-f]{64}"/)
      // No notification any database role could read carried the token.
      assert.ok(requests.length >= 1 && replies.length >= 1)
      for (const payload of [...requests, ...replies]) {
        assert.ok(!payload.includes(token))
        assert.ok(!payload.includes('oat01'))
      }

      // The replay returns the remembered outcome without asking the guest.
      assert.deepEqual(await check(body), held)
      assert.strictEqual(guestCalls.length, 1)
      // The same key with another token is a conflict, and also asks nothing.
      const changed = { ...body, token: token + '-other' }
      assert.strictEqual(await refusal(check(changed)), 'payload_conflict')
      assert.strictEqual(guestCalls.length, 1)
    },
  )

  test(
    'refusals keep no receipt: a busy guest, a lost answer, an expired start and a failed cancel',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const answers: WorkerCommandAnswer[] = [
        { provider: 'codex', outcome: 'busy' },
        { provider: 'codex', outcome: 'lost' },
        { provider: 'codex', outcome: 'expired' },
        { provider: 'codex', outcome: 'unavailable' },
      ]
      const { context } = await stack(fixture, async () => answers.shift()!)

      assert.strictEqual(await refusal(startSignIn(context, startBody())), 'credential_busy')
      // The guest may have started a sign-in before its answer was lost.
      assert.strictEqual(
        await refusal(startSignIn(context, startBody())),
        'credential_outcome_unknown',
      )
      // A start that only ended an expired attempt did nothing asked of it.
      assert.strictEqual(await refusal(startSignIn(context, startBody())), 'codex_sign_in_expired')
      const cancel = codexHoldCommand(
        context,
        { idempotency_key: randomUUID(), action: 'cancel', login_id: loginId },
        commandDeadline('codex'),
      )
      assert.strictEqual(await refusal(cancel), 'credential_unavailable')
      assert.deepEqual(await receipts(fixture), [])
    },
  )

  test('a retained Codex start holds no device user code', { timeout: 90_000 }, async (t) => {
    const fixture = await fixtureFor(t)
    const guest = guestSignIns()
    const { context, guestCalls } = await stack(fixture, guest.run)
    const body = startBody()
    const started = await startSignIn(context, body)
    assert.deepEqual(started, {
      state: 'pending',
      login_id: loginId,
      verification_url: device.verification_url,
    })
    const kept = await receipts(fixture)
    assert.strictEqual(kept.length, 1)
    assert.ok(!kept[0].response.includes(device.user_code))
    assert.deepEqual(await startSignIn(context, body), started)
    assert.strictEqual(guestCalls.length, 1)
  })

  test(
    'a lost answer is not success, the guest keeps its change, and the same key does not reach it again',
    { timeout: 120_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const guest = guestSignIns()
      const { context, guestCalls } = await stack(fixture, async (command, budgetMs) => {
        const answer = await guest.run(command)
        // The guest started the sign-in; its answer arrives after the API stopped waiting.
        await delay(budgetMs + 1000)
        return answer
      })
      const body = startBody()

      assert.strictEqual(
        await refusal(startSignIn(context, body, performance.now() + 5000)),
        'credential_outcome_unknown',
      )
      assert.strictEqual(guest.state.started, 1)
      assert.deepEqual(await receipts(fixture), [])
      // Until the late answer is dropped, the worker is still running that command.
      await delay(1500)

      // The same key, sent again as a new message, does not reach the guest and is not success.
      assert.strictEqual(
        await refusal(startSignIn(context, body, performance.now() + 5000)),
        'credential_command_dispatched',
      )
      assert.strictEqual(guestCalls.length, 1)
      assert.deepEqual(await receipts(fixture), [])
    },
  )

  test(
    'two requests with one key never both reach the guest, in one API process or two',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const guest = guestSignIns()
      const { context, guestCalls, client } = await stack(fixture, guest.run)
      const body = startBody()

      // The first handler is held after it holds the scope and before its command is sent.
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let entered!: () => void
      const holding = new Promise<void>((resolve) => {
        entered = resolve
      })
      const first = startSignIn(
        {
          ...context,
          worker: {
            send: async (...args) => {
              entered()
              await held
              return client.send(...args)
            },
          },
        },
        body,
      )
      await holding
      // The same process: the in-process set refuses, as the reentrant session lock would not.
      assert.strictEqual(
        await refusal(startSignIn(context, body)),
        'credential_command_in_progress',
      )
      // Another API process: its own lock connection meets the advisory lock.
      const otherLocks = database(fixture.api.url, 1)
      const other = { ...context, locks: commandLocks(otherLocks.pool) }
      fixture.defer(async () => {
        await other.locks.close()
        await otherLocks.close()
      })
      assert.strictEqual(await refusal(startSignIn(other, body)), 'credential_command_in_progress')
      assert.strictEqual(guestCalls.length, 0)

      release()
      const started = await first
      assert.strictEqual(started.state, 'pending')
      assert.strictEqual(guestCalls.length, 1)
      // Once the receipt is in, the other process replays it without the guest.
      assert.deepEqual(await startSignIn(other, body), started)
      assert.strictEqual(guestCalls.length, 1)
    },
  )

  test(
    'a repeated hold poll does not reach the guest and stores no poll',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const { context, guestCalls } = await stack(fixture, async () => ({
        provider: 'codex',
        outcome: 'pending',
        ...device,
      }))
      const poll = (idempotency_key: string) =>
        pollCodexHold(context, { idempotency_key, login_id: loginId }, commandDeadline('codex'))
      const key = randomUUID()
      assert.deepEqual(await poll(key), { state: 'pending', ...device })
      assert.strictEqual(await refusal(poll(key)), 'credential_command_dispatched')
      assert.strictEqual(guestCalls.length, 1)
      // The next poll has a new key.
      assert.strictEqual((await poll(randomUUID())).state, 'pending')
      assert.strictEqual(guestCalls.length, 2)
      assert.deepEqual(await receipts(fixture), [])
    },
  )
})
