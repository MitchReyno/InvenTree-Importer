import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, type TestContext, describe } from 'vitest'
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
  changeClaudeCredential,
  changeCodexSignIn,
  commandLocks,
  pollCodexSignIn,
  readClaudeCredential,
  type CredentialCommandContext,
} from './credentials/credential-commands.service.ts'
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
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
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

  /** A guest store the bridge stand-in changes as the real Claude store does. */
  function guestStore() {
    const store = {
      revision: randomUUID(),
      token: undefined as string | undefined,
      generation: 0,
    }
    // The guest's version 2 answers report its default; this stand-in keeps one version at a time.
    const fact = () => ({
      version_id: store.token === undefined ? null : 'a'.repeat(32),
      epoch: 'e'.repeat(32),
      generation: store.generation,
    })
    const run = async (command: CredentialCommand): Promise<WorkerCommandAnswer> => {
      if (command.provider !== 'claude') {
        return { provider: command.provider, outcome: 'unavailable' }
      }
      if (command.action === 'read') {
        return {
          provider: 'claude',
          outcome: 'read',
          saved: store.token !== undefined,
          revision: store.revision,
          default: fact(),
        }
      }
      if (command.action !== 'save' && command.action !== 'remove') {
        return { provider: 'claude', outcome: 'unavailable' }
      }
      if (command.revision !== store.revision) {
        return { provider: 'claude', outcome: 'stale' }
      }
      store.revision = randomUUID()
      store.token = command.action === 'save' ? command.token : undefined
      store.generation += 1
      const outcome = command.action === 'save' ? 'saved' : 'removed'
      return { provider: 'claude', outcome, revision: store.revision, default: fact() }
    }
    return { store, run }
  }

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

  test('a stalled receipt checkout cannot outlive the route or write a late receipt', async (t) => {
    const fixture = await fixtureFor(t)
    const guest = guestStore()
    const { context } = await stack(fixture, guest.run)
    const body = {
      idempotency_key: randomUUID(),
      action: 'save' as const,
      revision: guest.store.revision,
      token,
    }
    // Block the lookup before sending, then block a separate checkout after acknowledgement.
    const occupied = await context.pool.connect()
    try {
      assert.strictEqual(
        await refusal(changeClaudeCredential(context, body, performance.now() + 150)),
        'credential_unavailable',
      )
    } finally {
      occupied.release()
    }
    assert.strictEqual(guest.store.generation, 0)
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
        await refusal(changeClaudeCredential(blocked, body, performance.now() + 3400)),
        'credential_outcome_unknown',
      )
    } finally {
      release()
    }
    assert.strictEqual(guest.store.generation, 1)
    await context.pool.query('SELECT 1')
    assert.deepEqual(await receipts(fixture), [])
  })

  test('a blocked receipt insert is abandoned after acknowledgement', async (t) => {
    const fixture = await fixtureFor(t)
    const guest = guestStore()
    const { context, guestCalls } = await stack(fixture, guest.run)
    const body = {
      idempotency_key: randomUUID(),
      action: 'save' as const,
      revision: guest.store.revision,
      token,
    }
    // SHARE allows the replay lookup and blocks INSERT. Keep it until the route answers.
    const blocker = await fixture.db.pool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE idempotency_record IN SHARE MODE')
      const deadline = performance.now() + 3500
      assert.strictEqual(
        await refusal(changeClaudeCredential(context, body, deadline)),
        'credential_outcome_unknown',
      )
      assert.ok(performance.now() < deadline + 1000, 'answered before the 5 s statement timeout')
    } finally {
      await blocker.query('ROLLBACK')
      blocker.release()
    }
    assert.strictEqual(guestCalls.length, 1)
    assert.strictEqual(guest.store.generation, 1)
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
    'a save keeps a receipt with a digest and no token, and its replay does not reach the guest',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const requests = await eavesdrop(fixture, COMMAND_REQUEST_CHANNEL)
      const replies = await eavesdrop(fixture, COMMAND_REPLY_CHANNEL)
      const guest = guestStore()
      const { context, guestCalls } = await stack(fixture, guest.run)

      const read = await readClaudeCredential(context)
      assert.deepEqual(read, { saved: false, revision: guest.store.revision })
      // The read changes nothing and keeps nothing.
      assert.deepEqual(await receipts(fixture), [])

      const key = randomUUID()
      const body = { idempotency_key: key, action: 'save' as const, revision: read.revision, token }
      const saved = await changeClaudeCredential(context, body)
      assert.deepEqual(saved, { outcome: 'saved', revision: guest.store.revision })
      assert.strictEqual(guest.store.token, token)

      const kept = await receipts(fixture)
      assert.strictEqual(kept.length, 1)
      assert.ok(!kept[0].semantic.includes(token))
      assert.ok(!kept[0].response.includes(token))
      assert.match(kept[0].semantic, /"token_sha256":"[0-9a-f]{64}"/)
      // No notification any database role could read carried the token.
      assert.ok(requests.length >= 2 && replies.length >= 2)
      for (const payload of [...requests, ...replies]) {
        assert.ok(!payload.includes(token))
        assert.ok(!payload.includes('oat01'))
      }

      // The replay returns the remembered outcome without asking the guest.
      const calls = guestCalls.length
      assert.deepEqual(await changeClaudeCredential(context, body), saved)
      assert.strictEqual(guestCalls.length, calls)
      // The same key with another token is a conflict, and also asks nothing.
      const changed = { ...body, token: token + '-other' }
      assert.strictEqual(
        await refusal(changeClaudeCredential(context, changed)),
        'payload_conflict',
      )
      assert.strictEqual(guestCalls.length, calls)
    },
  )

  test(
    'refusals keep no receipt: a stale revision, a busy guest, a lost answer, an expired cleanup and a signed-in start',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const answers: WorkerCommandAnswer[] = [
        { provider: 'claude', outcome: 'stale' },
        { provider: 'claude', outcome: 'busy' },
        { provider: 'claude', outcome: 'lost' },
        { provider: 'codex', outcome: 'expired' },
        {
          provider: 'codex',
          outcome: 'connected',
          default: { epoch: 'e'.repeat(32), generation: 1, version_id: 'a'.repeat(32) },
        },
        { provider: 'codex', outcome: 'expired' },
        { provider: 'codex', outcome: 'unavailable' },
      ]
      const { context } = await stack(fixture, async () => answers.shift()!)
      const revision = randomUUID()
      const start = () =>
        changeCodexSignIn(context, { idempotency_key: randomUUID(), action: 'start' })

      const stale = changeClaudeCredential(context, {
        idempotency_key: randomUUID(),
        action: 'save',
        revision,
        token,
      })
      assert.strictEqual(await refusal(stale), 'credential_revision_conflict')
      const busy = changeClaudeCredential(context, {
        idempotency_key: randomUUID(),
        action: 'remove',
        revision,
      })
      assert.strictEqual(await refusal(busy), 'credential_busy')
      // The guest may have saved before its answer was lost.
      const lost = changeClaudeCredential(context, {
        idempotency_key: randomUUID(),
        action: 'save',
        revision,
        token,
      })
      assert.strictEqual(await refusal(lost), 'credential_outcome_unknown')
      // A start or a disconnect that only ended an expired attempt did nothing asked of it.
      assert.strictEqual(await refusal(start()), 'codex_sign_in_expired')
      assert.strictEqual(await refusal(start()), 'codex_already_signed_in')
      const disconnect = changeCodexSignIn(context, {
        idempotency_key: randomUUID(),
        action: 'disconnect',
      })
      assert.strictEqual(await refusal(disconnect), 'codex_sign_in_expired')
      assert.strictEqual(
        await refusal(
          changeCodexSignIn(context, {
            idempotency_key: randomUUID(),
            action: 'cancel',
            login_id: loginId,
          }),
        ),
        'credential_unavailable',
      )
      assert.deepEqual(await receipts(fixture), [])
    },
  )

  test('a retained Codex start holds no device user code', { timeout: 90_000 }, async (t) => {
    const fixture = await fixtureFor(t)
    const { context, guestCalls } = await stack(fixture, async (command) => {
      if (command.provider === 'codex' && command.action === 'start') {
        return { provider: 'codex', outcome: 'pending', ...device }
      }
      return { provider: command.provider, outcome: 'unavailable' }
    })
    const body = { idempotency_key: randomUUID(), action: 'start' as const }
    const started = await changeCodexSignIn(context, body)
    assert.deepEqual(started, {
      state: 'pending',
      login_id: loginId,
      verification_url: device.verification_url,
    })
    const kept = await receipts(fixture)
    assert.strictEqual(kept.length, 1)
    assert.ok(!kept[0].response.includes(device.user_code))
    assert.deepEqual(await changeCodexSignIn(context, body), started)
    assert.strictEqual(guestCalls.length, 1)
  })

  test(
    'a lost answer is not success, the guest keeps its write, and the same key does not reach it again',
    { timeout: 120_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const guest = guestStore()
      let loseAnswers = true
      const { context, guestCalls } = await stack(fixture, async (command, budgetMs) => {
        const answer = await guest.run(command)
        if (loseAnswers && command.provider === 'claude' && command.action === 'save') {
          // The guest saved; its answer arrives after the API stopped waiting.
          await delay(budgetMs + 1000)
        }
        return answer
      })
      const before = guest.store.revision
      const body = {
        idempotency_key: randomUUID(),
        action: 'save' as const,
        revision: before,
        token,
      }

      assert.strictEqual(
        await refusal(changeClaudeCredential(context, body)),
        'credential_outcome_unknown',
      )
      assert.strictEqual(guest.store.token, token)
      assert.deepEqual(await receipts(fixture), [])
      // Until the late answer is dropped, the worker is still running that command.
      await delay(1500)
      // A following read shows the revision the guest made.
      loseAnswers = false
      const read = await readClaudeCredential(context)
      assert.deepEqual(read, { saved: true, revision: guest.store.revision })
      assert.notStrictEqual(read.revision, before)

      // The same key, sent again as a new message, does not reach the guest and is not success.
      const calls = guestCalls.length
      assert.strictEqual(
        await refusal(changeClaudeCredential(context, body)),
        'credential_command_dispatched',
      )
      assert.strictEqual(guestCalls.length, calls)
      assert.deepEqual(await receipts(fixture), [])
    },
  )

  test(
    'two requests with one key never both reach the guest, in one API process or two',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const guest = guestStore()
      const { context, guestCalls, client } = await stack(fixture, guest.run)
      const revision = guest.store.revision
      const body = { idempotency_key: randomUUID(), action: 'save' as const, revision, token }

      // The first handler is held after it holds the scope and before its command is sent.
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let entered!: () => void
      const holding = new Promise<void>((resolve) => {
        entered = resolve
      })
      const first = changeClaudeCredential(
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
        await refusal(changeClaudeCredential(context, body)),
        'credential_command_in_progress',
      )
      // Another API process: its own lock connection meets the advisory lock.
      const otherLocks = database(fixture.api.url, 1)
      const other = { ...context, locks: commandLocks(otherLocks.pool) }
      fixture.defer(async () => {
        await other.locks.close()
        await otherLocks.close()
      })
      assert.strictEqual(
        await refusal(changeClaudeCredential(other, body)),
        'credential_command_in_progress',
      )
      assert.strictEqual(guestCalls.length, 0)

      release()
      const saved = await first
      assert.strictEqual(saved.outcome, 'saved')
      assert.strictEqual(guestCalls.length, 1)
      // Once the receipt is in, the other process replays it without the guest.
      assert.deepEqual(await changeClaudeCredential(other, body), saved)
      assert.strictEqual(guestCalls.length, 1)
    },
  )

  test(
    'a repeated Codex status poll does not reach the guest and stores no poll',
    { timeout: 90_000 },
    async (t) => {
      const fixture = await fixtureFor(t)
      const { context, guestCalls } = await stack(fixture, async () => ({
        provider: 'codex',
        outcome: 'pending',
        ...device,
      }))
      const poll = { idempotency_key: randomUUID(), login_id: loginId }
      assert.deepEqual(await pollCodexSignIn(context, poll), { state: 'pending', ...device })
      assert.strictEqual(
        await refusal(pollCodexSignIn(context, poll)),
        'credential_command_dispatched',
      )
      assert.strictEqual(guestCalls.length, 1)
      // The next poll has a new key.
      assert.strictEqual(
        (await pollCodexSignIn(context, { ...poll, idempotency_key: randomUUID() })).state,
        'pending',
      )
      assert.strictEqual(guestCalls.length, 2)
      assert.deepEqual(await receipts(fixture), [])
    },
  )
})
