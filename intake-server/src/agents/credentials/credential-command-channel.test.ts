import { systemClock } from '#/time/clock.ts'
import { manualClock, useSystemClock, useClock } from '#test/support/clocks.ts'
import { assert, test, describe, vi } from 'vitest'
import { deferred } from '@invimport/test-kit'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import {
  COMMAND_REPLY_CHANNEL,
  COMMAND_REQUEST_CHANNEL,
  credentialCommandClient,
  credentialCommandServer,
  openMessage,
  sealMessage,
  type CommandHeader,
  type CommandRunner,
  type WorkerCommandAnswer,
} from './credential-command-channel.ts'
import {
  REPLY_MARGIN_MS,
  serveProviderStatusRequests,
} from '#/agents/providers/provider-status-channel.ts'
import type { CredentialCommand } from '#/agents/shared-vm/credentials/credential-command.ts'

useSystemClock()

describe('credential-command-channel', () => {
  const binding = {
    actorId: '10000000-0000-4000-8000-000000000001',
    targetId: '10000000-0000-4000-8000-000000000002',
    targetContextId: '10000000-0000-4000-8000-000000000003',
    channelSecret: 'channel-secret-for-the-credential-command-tests',
  }
  const token = 'sk-ant-oat01-channel-sentinel-token'
  const ownerId = '30000000-0000-4000-8000-000000000001'
  const versionId = 'a'.repeat(32)
  const check: CredentialCommand = {
    provider: 'claude',
    action: 'check',
    kind: 'token',
    token,
    owner_id: ownerId,
  }
  const poll: CredentialCommand = {
    provider: 'codex',
    action: 'poll_sign_in_hold',
    login_id: 'be8d5568-670e-4618-a98a-557c7c7862d0',
    owner_id: ownerId,
  }
  const heldAnswer = {
    provider: 'claude',
    outcome: 'held',
    version_id: versionId,
    model_count: 3,
    checked: 'provider',
    listed: false,
  } as const

  function header(overrides: Partial<CommandHeader> = {}): CommandHeader {
    return {
      protocol: 'bench-credential-command/1',
      kind: 'request',
      id: randomUUID(),
      actor_id: binding.actorId,
      target_id: binding.targetId,
      target_context_id: binding.targetContextId,
      dispatch_key: randomUUID(),
      expires_at: Date.now() + 5000,
      ...overrides,
    }
  }

  /** A pool whose clients record each `pg_notify` and answer `LISTEN` and `UNLISTEN` at once. */
  function notifyingPool() {
    const sent: { channel: string; payload: string }[] = []
    const { pool, clients } = fakePool([
      {
        match: 'pg_notify',
        reply: ([channel, payload]) => {
          sent.push({ channel: channel as string, payload: payload as string })
          return []
        },
      },
      { match: /^(UN)?LISTEN /, reply: () => [] },
    ])
    return { pool, sent, clients }
  }

  function recordingRunner(
    answer: WorkerCommandAnswer = { provider: 'claude', outcome: 'refused' },
  ) {
    const runs: CredentialCommand[] = []
    const run: CommandRunner = async (command) => {
      runs.push(command)
      return command.provider === answer.provider
        ? answer
        : { provider: command.provider, outcome: 'busy' }
    }
    return { runs, run }
  }

  async function settle() {
    await delay(20)
  }

  /** The guest default a version 2 answer reports: none, in a fresh store. */

  test('a sealed command carries no plaintext token, and opens only as itself', () => {
    const sealedHeader = header()
    const payload = sealMessage(binding, sealedHeader, { command: check })
    assert.ok(!payload.includes(token))
    assert.ok(!payload.includes('oat01'))
    assert.ok(
      !Buffer.from(payload).toString('base64').includes(Buffer.from(token).toString('base64')),
    )

    const opened = openMessage(binding, 'request', payload)
    assert.deepEqual(opened, { header: sealedHeader, body: { command: check } })
    // A request cannot pass as a reply, nor open under another secret or scope.
    assert.strictEqual(openMessage(binding, 'reply', payload), undefined)
    assert.strictEqual(
      openMessage({ ...binding, channelSecret: 'another-secret' }, 'request', payload),
      undefined,
    )
    assert.strictEqual(
      openMessage({ ...binding, actorId: randomUUID() }, 'request', payload),
      undefined,
    )

    // Moving the sealed body under a changed header fails authentication.
    const message = JSON.parse(payload) as Record<string, string>
    const changes: Partial<CommandHeader>[] = [
      { dispatch_key: randomUUID() },
      { expires_at: sealedHeader.expires_at + 1 },
      { id: randomUUID() },
    ]
    for (const change of changes) {
      const moved = JSON.stringify({
        ...message,
        h: JSON.stringify({ ...sealedHeader, ...change }),
      })
      assert.strictEqual(openMessage(binding, 'request', moved), undefined, JSON.stringify(change))
    }
  })

  test('the same message reaches the guest once, after a listener reconnect too', async () => {
    const { pool, sent, clients } = notifyingPool()
    const { runs, run } = recordingRunner()
    const commands = credentialCommandServer(pool, binding, run)
    const status = serveProviderStatusRequests(
      pool,
      binding,
      async () => {
        throw new Error('no status here')
      },
      { [COMMAND_REQUEST_CHANNEL]: commands.receive },
    )
    try {
      const payload = sealMessage(binding, header(), { command: check })
      const notify = (client: EventEmitter) =>
        client.emit('notification', { channel: COMMAND_REQUEST_CHANNEL, payload })

      await settle()
      const first = clients[0]
      notify(first)
      notify(first)
      await settle()
      assert.strictEqual(runs.length, 1)

      // The listening connection fails; the worker listens again on a new one.
      first.emit('error', new Error('terminated'))
      const relistened = Date.now() + 3000
      while (clients.length < 2 && Date.now() < relistened) {
        await delay(20)
      }
      await settle()
      notify(clients.at(-1)!)
      await settle()
      assert.strictEqual(runs.length, 1)
      // One reply went out, sealed and without the token.
      const replies = sent.filter((message) => message.channel === COMMAND_REPLY_CHANNEL)
      assert.strictEqual(replies.length, 1)
      assert.ok(!replies[0].payload.includes(token))
    } finally {
      await status.close()
      await commands.close()
    }
  })

  test('a wall clock stepped back revives no expired message', async (t) => {
    const { pool } = notifyingPool()
    const { runs, run } = recordingRunner()
    let wall = Date.now()
    useClock(t, { ...systemClock, epochMs: () => wall })
    const commands = credentialCommandServer(pool, binding, run)
    const start = wall
    const replayed = sealMessage(
      binding,
      header({ dispatch_key: null, expires_at: start + 1000 }),
      { command: poll },
    )

    commands.receive(replayed)
    await settle()
    assert.strictEqual(runs.length, 1)
    // Past its expiry, another message prunes it from the accepted set.
    wall = start + 2000
    commands.receive(
      sealMessage(binding, header({ dispatch_key: null, expires_at: wall + 1000 }), {
        command: poll,
      }),
    )
    await settle()
    assert.strictEqual(runs.length, 2)
    // The wall clock steps back to before the first expiry.
    wall = start
    commands.receive(replayed)
    await settle()
    assert.strictEqual(runs.length, 2)
    await commands.close()
  })

  test('a dispatch key reaches the guest once, on a new message too, and a refusal is not success', async () => {
    const { pool, sent } = notifyingPool()
    const { runs, run } = recordingRunner({
      provider: 'codex',
      outcome: 'pending',
      login_id: 'be8d5568-670e-4618-a98a-557c7c7862d0',
      verification_url: 'https://auth.openai.com/codex/device',
      user_code: 'ABCD-1234',
    })
    const commands = credentialCommandServer(pool, binding, run)
    const key = randomUUID()

    commands.receive(sealMessage(binding, header({ dispatch_key: key }), { command: poll }))
    await settle()
    // The same poll again, as a new message with the same key.
    const again = header({ dispatch_key: key })
    commands.receive(sealMessage(binding, again, { command: poll }))
    await settle()
    assert.strictEqual(runs.length, 1)

    const reply = sent.map((message) => openMessage(binding, 'reply', message.payload)).at(-1)
    assert.strictEqual(reply?.header.id, again.id)
    assert.deepEqual(reply?.body, { answer: { provider: 'codex', outcome: 'already_dispatched' } })
    // The next poll has its own key and reaches the guest.
    commands.receive(sealMessage(binding, header(), { command: poll }))
    await settle()
    assert.strictEqual(runs.length, 2)
    await commands.close()
  })

  test('a second command while one runs is answered busy, and is not run later', async () => {
    const { pool, sent } = notifyingPool()
    const runs: CredentialCommand[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const commands = credentialCommandServer(pool, binding, async (command) => {
      runs.push(command)
      await held
      return heldAnswer
    })
    commands.receive(sealMessage(binding, header(), { command: check }))
    await settle()
    const second = header()
    commands.receive(sealMessage(binding, second, { command: check }))
    await settle()
    const busy = openMessage(binding, 'reply', sent.at(-1)!.payload)
    assert.strictEqual(busy?.header.id, second.id)
    assert.deepEqual(busy?.body, { answer: { provider: 'claude', outcome: 'busy' } })
    release()
    await commands.close()
    assert.strictEqual(runs.length, 1)
  })

  test('a request past its deadline, or too far ahead, is not run', async () => {
    const { pool } = notifyingPool()
    const { runs, run } = recordingRunner()
    const commands = credentialCommandServer(pool, binding, run)
    commands.receive(
      sealMessage(binding, header({ expires_at: Date.now() - 1 }), { command: check }),
    )
    commands.receive(
      sealMessage(binding, header({ expires_at: Date.now() + 10 * 60_000 }), { command: check }),
    )
    // A body that isn't a command the guest would accept.
    commands.receive(
      sealMessage(binding, header(), { command: { ...check, token: 'sk-ant-api03-x' } }),
    )
    await settle()
    assert.strictEqual(runs.length, 0)
    await commands.close()
  })

  /** A reply listener's pool: its one client lets a test deliver notifications. */
  function listeningPool() {
    const { pool, clients } = fakePool([{ match: /^LISTEN /, reply: () => [] }])
    return { pool, listeners: clients }
  }

  test('the API takes the reply to its own request, and drops one after its deadline', async () => {
    const listen = listeningPool()
    const send = notifyingPool()
    const client = credentialCommandClient(listen.pool, send.pool, binding)
    try {
      const answering = client.send(check, randomUUID(), 2000)
      await settle()
      const request = openMessage(binding, 'request', send.sent[0].payload)
      assert.ok(request)
      assert.ok(!send.sent[0].payload.includes(token))
      // Another request's reply, then a reply carrying a token, are both ignored.
      const other = sealMessage(
        binding,
        { ...request.header, kind: 'reply', id: randomUUID() },
        {
          answer: { provider: 'claude', outcome: 'refused' },
        },
      )
      const leaking = sealMessage(
        binding,
        { ...request.header, kind: 'reply' },
        {
          answer: { ...heldAnswer, token },
        },
      )
      const reply = sealMessage(
        binding,
        { ...request.header, kind: 'reply' },
        {
          answer: heldAnswer,
        },
      )
      for (const payload of [other, leaking, reply]) {
        listen.listeners[0].emit('notification', { channel: COMMAND_REPLY_CHANNEL, payload })
      }
      assert.deepEqual(await answering, {
        provider: 'claude',
        outcome: 'held',
        version_id: versionId,
        model_count: 3,
        checked: 'provider',
        listed: false,
      })

      // No reply in time is no answer: the guest may or may not have acted.
      const started = Date.now()
      const late = client.send(check, randomUUID(), 300)
      await settle()
      const lateRequest = openMessage(binding, 'request', send.sent[1].payload)!
      assert.strictEqual(await late, undefined)
      assert.ok(Date.now() - started < 600)
      const lateReply = sealMessage(
        binding,
        { ...lateRequest.header, kind: 'reply' },
        {
          answer: heldAnswer,
        },
      )
      listen.listeners[0].emit('notification', {
        channel: COMMAND_REPLY_CHANNEL,
        payload: lateReply,
      })
    } finally {
      await client.close()
    }
  })

  test('a reply arriving at or after the deadline is no answer, whatever settles first', async () => {
    const listen = listeningPool()
    const realNow = performance.now.bind(performance)
    let late = 0
    vi.spyOn(performance, 'now').mockImplementation(() => realNow() + late)
    // The notification query delivers the reply, but only once the deadline has passed; the query
    // then completes at once, before the API's own expiry timer has fired.
    const { pool: sendPool } = fakePool([
      {
        match: 'pg_notify',
        reply: (values) => {
          const request = openMessage(binding, 'request', values[1] as string)!
          const reply = sealMessage(
            binding,
            { ...request.header, kind: 'reply' },
            { answer: heldAnswer },
          )
          late = 1000
          listen.listeners[0].emit('notification', {
            channel: COMMAND_REPLY_CHANNEL,
            payload: reply,
          })
          return []
        },
      },
    ])
    const client = credentialCommandClient(listen.pool, sendPool, binding)
    try {
      assert.strictEqual(await client.send(check, randomUUID(), 300), undefined)
    } finally {
      await client.close()
    }
  })

  test('a caller waiting through a failed listen is answered once the listener recovers', async () => {
    const listeners: EventEmitter[] = []
    let attempts = 0
    const listenPool = {
      connect: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('connection refused')
        }
        const client = Object.assign(new EventEmitter(), {
          query: async () => ({ rows: [] }),
          release: () => {},
        })
        listeners.push(client)
        return client
      },
    } as unknown as Pool
    const send = notifyingPool()
    const client = credentialCommandClient(listenPool, send.pool, binding)
    try {
      const answering = client.send(check, randomUUID(), 5000)
      while (send.sent.length === 0) {
        await delay(20)
      }
      const request = openMessage(binding, 'request', send.sent[0].payload)!
      const reply = sealMessage(
        binding,
        { ...request.header, kind: 'reply' },
        {
          answer: heldAnswer,
        },
      )
      listeners[0].emit('notification', { channel: COMMAND_REPLY_CHANNEL, payload: reply })
      assert.deepEqual(await answering, {
        provider: 'claude',
        outcome: 'held',
        version_id: versionId,
        model_count: 3,
        checked: 'provider',
        listed: false,
      })
      assert.strictEqual(attempts, 2)
    } finally {
      await client.close()
    }
  })

  test('no key comes from a missing or short secret, so nothing is sealed under a known key', () => {
    for (const channelSecret of ['', 'too-short']) {
      const weak = { ...binding, channelSecret }
      assert.throws(() => sealMessage(weak, header(), { command: check }), /processing_channel/)
      const sealed = sealMessage(binding, header(), { command: check })
      assert.strictEqual(openMessage(weak, 'request', sealed), undefined)
    }
  })

  test('a lock lost, or a deadline passed, before publishing sends nothing and says so', async () => {
    const listen = listeningPool()
    const send = notifyingPool()
    const client = credentialCommandClient(listen.pool, send.pool, binding)
    try {
      assert.deepEqual(await client.send(check, randomUUID(), 2000, () => false), {
        provider: 'claude',
        outcome: 'not_sent',
      })
      assert.strictEqual(send.sent.length, 0)
    } finally {
      await client.close()
    }
    // The listener never becomes ready, so the deadline passes before anything is published.
    const never = { connect: () => new Promise(() => {}) } as unknown as Pool
    const waiting = credentialCommandClient(never, send.pool, binding)
    assert.deepEqual(await waiting.send(check, randomUUID(), 100), {
      provider: 'claude',
      outcome: 'not_sent',
    })
    assert.strictEqual(send.sent.length, 0)
  })

  async function flushMicrotasks(turns = 8) {
    for (let i = 0; i < turns; i += 1) {
      await Promise.resolve()
    }
  }

  test('worker floors fractional command budgets and refuses sub-1-ms work budgets', async (t) => {
    const wall = 1_700_000_000_000
    let readings: number[] = []
    let fallbackNow = 0
    useClock(t, {
      ...systemClock,
      epochMs: () => wall,
      wallNow: () => new Date(wall),
      now: () => readings.shift() ?? fallbackNow,
    })
    const { pool } = notifyingPool()
    const budgets: number[] = []
    const commands = credentialCommandServer(pool, binding, async (command, budgetMs) => {
      budgets.push(budgetMs)
      return { provider: command.provider, outcome: 'service_unavailable' }
    })
    // Fractional work budget: 13 - 0.3 = 12.7 ms left after REPLY_MARGIN_MS -> floors to 12.
    readings = [0, 0.3]
    fallbackNow = 0.3
    commands.receive(
      sealMessage(
        binding,
        header({
          dispatch_key: null,
          expires_at: wall + REPLY_MARGIN_MS + 13,
        }),
        { command: poll },
      ),
    )
    await flushMicrotasks()
    // Sub-1-ms work budget: 1 - 0.3 = 0.7 ms left after REPLY_MARGIN_MS -> refused before run.
    readings = [10, 10.3]
    fallbackNow = 10.3
    commands.receive(
      sealMessage(
        binding,
        header({
          dispatch_key: null,
          expires_at: wall + REPLY_MARGIN_MS + 1,
        }),
        { command: poll },
      ),
    )
    await flushMicrotasks()
    await commands.close()
    assert.deepEqual(budgets, [12])
  })

  test('after a wall rollback, a fresh command inside REPLY_MARGIN_MS makes zero guest calls while one outside runs', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const { pool } = notifyingPool()
    const budgets: number[] = []
    const commands = credentialCommandServer(pool, binding, async (command, budgetMs) => {
      budgets.push(budgetMs)
      return { provider: command.provider, outcome: 'service_unavailable' }
    })
    // First command advances and latches nondecreasingNow at T0 + 2000.
    manual.advance(2000)
    const latched = manual.clock.epochMs()
    commands.receive(
      sealMessage(binding, header({ dispatch_key: null, expires_at: latched + 1000 }), {
        command: poll,
      }),
    )
    await flushMicrotasks()
    assert.equal(budgets.length, 1)

    // Wall clock rolls back by 2 s; nondecreasingNow stays at `latched`.
    manual.stepWall(-2000)
    // Fresh command inside REPLY_MARGIN_MS of `latched`: 100 ms remaining -> < 1 ms work budget -> zero guest calls.
    commands.receive(
      sealMessage(binding, header({ dispatch_key: null, expires_at: latched + 100 }), {
        command: poll,
      }),
    )
    await flushMicrotasks()
    assert.equal(budgets.length, 1)

    // Valid control outside REPLY_MARGIN_MS of `latched`: 200 ms remaining -> 50 ms work budget -> runs.
    commands.receive(
      sealMessage(binding, header({ dispatch_key: null, expires_at: latched + 200 }), {
        command: poll,
      }),
    )
    await flushMicrotasks()
    await commands.close()
    assert.deepEqual(budgets, [850, 50])
  })

  test('a deferred pg_notify settling after stepNow crosses deadline returns unknown outcome with one send and discards connection', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const listen = listeningPool()

    // Case 1: pg_notify settles after stepNow crosses deadline -> unknown outcome, one send, discarded connection.
    const lateGate = deferred<{ rows: unknown[] }>()
    let lateSends = 0
    const lateReleased: (boolean | undefined)[] = []
    const lateClient = Object.assign(new EventEmitter(), {
      query: () => {
        lateSends += 1
        return lateGate.promise
      },
      release: (destroy?: boolean) => {
        lateReleased.push(destroy)
      },
    })
    const latePool = { connect: () => Promise.resolve(lateClient) } as unknown as Pool
    const lateCommandClient = credentialCommandClient(listen.pool, latePool, binding)
    try {
      const sending = lateCommandClient.send(check, randomUUID(), 300)
      await flushMicrotasks()
      assert.equal(lateSends, 1)
      // Cross deadline before timer fires while pg_notify is still in flight.
      manual.stepNow(350)
      lateGate.resolve({ rows: [] })
      assert.equal(await sending, undefined)
      assert.equal(lateSends, 1)
      assert.deepEqual(lateReleased, [true])
    } finally {
      await lateCommandClient.close()
    }

    // Case 2 (control): pg_notify settles before deadline -> connection reused, reply accepted.
    const timelyGate = deferred<{ rows: unknown[] }>()
    let timelySends = 0
    let sentPayload: string | undefined
    const timelyReleased: (boolean | undefined)[] = []
    const timelyClient = Object.assign(new EventEmitter(), {
      query: (_sql: string, params?: string[]) => {
        timelySends += 1
        sentPayload = params?.[1]
        return timelyGate.promise
      },
      release: (destroy?: boolean) => {
        timelyReleased.push(destroy)
      },
    })
    const timelyPool = { connect: () => Promise.resolve(timelyClient) } as unknown as Pool
    const timelyCommandClient = credentialCommandClient(listen.pool, timelyPool, binding)
    try {
      const sending = timelyCommandClient.send(check, randomUUID(), 300)
      await flushMicrotasks()
      assert.equal(timelySends, 1)
      manual.stepNow(299)
      timelyGate.resolve({ rows: [] })
      await flushMicrotasks()
      assert.deepEqual(timelyReleased, [undefined])
      const request = openMessage(binding, 'request', sentPayload)!
      const reply = sealMessage(
        binding,
        { ...request.header, kind: 'reply' },
        { answer: heldAnswer },
      )
      listen.listeners.at(-1)!.emit('notification', {
        channel: COMMAND_REPLY_CHANNEL,
        payload: reply,
      })
      assert.deepEqual(await sending, {
        provider: 'claude',
        outcome: 'held',
        version_id: versionId,
        model_count: 3,
        checked: 'provider',
        listed: false,
      })
    } finally {
      await timelyCommandClient.close()
    }
  })
})
