import { systemClock } from '#/time/clock.ts'
import { manualClock, useSystemClock, useClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { deferred } from '@invimport/test-kit'
import { EventEmitter } from 'node:events'
import { createHmac } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  notifyBefore,
  REPLY_MARGIN_MS,
  requestProviderStatus,
  serveProviderStatusRequests,
  type DisplayProviderStatuses,
  STATUS_REPLY_CHANNEL,
  STATUS_REQUEST_CHANNEL,
} from './provider-status-channel.ts'
import { workerStatusSource } from './provider-status.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'

useSystemClock()

describe('provider-status-channel', () => {
  const binding = {
    actorId: '10000000-0000-4000-8000-000000000001',
    targetId: '10000000-0000-4000-8000-000000000002',
    targetContextId: '10000000-0000-4000-8000-000000000003',
    channelSecret: 'channel-secret-for-the-status-exchange-tests',
  }

  /** A pool whose one client never answers the named statement, recording how it is released. */
  function stallingPool(stalls: 'LISTEN' | 'pg_notify' | 'UNLISTEN' | 'connect' | 'refused') {
    const released: (boolean | undefined)[] = []
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string) =>
        sql.includes(stalls) ? new Promise(() => {}) : Promise.resolve({ rows: [] }),
      release: (destroy?: boolean) => {
        released.push(destroy)
      },
    })
    const pool = {
      connect: () => {
        if (stalls === 'connect') {
          return new Promise(() => {})
        }
        if (stalls === 'refused') {
          return Promise.reject(new Error('connection refused'))
        }
        return Promise.resolve(client)
      },
    } as unknown as Pool
    return { pool, released, client }
  }

  for (const phase of ['connect', 'refused', 'LISTEN', 'pg_notify'] as const) {
    test(`a request whose ${phase} phase stalls or fails ends within its deadline`, async () => {
      const { pool, released } = stallingPool(phase)
      const started = Date.now()
      assert.strictEqual(await requestProviderStatus(pool, binding, 300), undefined)
      const elapsed = Date.now() - started
      assert.ok(elapsed < 450, `took ${elapsed} ms`)
      if (phase === 'connect' || phase === 'refused') {
        assert.deepEqual(released, [])
      } else {
        // A connection left in an unknown state is closed, not reused.
        assert.deepEqual(released, [true])
      }
    })
  }

  test('a connection lost while waiting ends the request and is closed', async () => {
    const { pool, released, client } = stallingPool('UNLISTEN')
    const waiting = requestProviderStatus(pool, binding, 2000)
    await new Promise((resolve) => setTimeout(resolve, 50))
    client.emit('error', new Error('terminated'))
    const started = Date.now()
    assert.strictEqual(await waiting, undefined)
    assert.ok(Date.now() - started < 300)
    assert.deepEqual(released, [true])
  })

  /** Signs a message as the API and worker do, from the channel secret alone. */
  function signed(kind: 'request' | 'reply', body: unknown) {
    const key = createHmac('sha256', binding.channelSecret)
      .update('bench-provider-status/1')
      .digest()
    const text = JSON.stringify(body)
    return createHmac('sha256', key).update(`${kind}\n${text}`).digest('hex') + '.' + text
  }

  const signedReply = (id: string, status: unknown) => signed('reply', { id, status })

  test('a reply arrives, then a stalled UNLISTEN closes the connection within the budget', async () => {
    const checkedAt = '2026-11-24T00:10:58.000Z'
    const status: DisplayProviderStatuses = {
      claude: { state: 'not_saved', checked_at: checkedAt },
      codex: { state: 'signed_in', checked_at: checkedAt, refreshing: false },
    }
    const queries: string[] = []
    const released: (boolean | undefined)[] = []
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        queries.push(sql)
        if (sql.includes('UNLISTEN')) {
          return new Promise(() => {})
        }
        if (sql.includes('pg_notify')) {
          const id = (JSON.parse(params![1].slice(65)) as { id: string }).id
          setTimeout(() => {
            client.emit('notification', {
              channel: STATUS_REPLY_CHANNEL,
              payload: signedReply(id, status),
            })
          }, 20)
        }
        return Promise.resolve({ rows: [] })
      },
      release: (destroy?: boolean) => {
        released.push(destroy)
      },
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool
    const started = Date.now()
    assert.deepEqual(await requestProviderStatus(pool, binding, 1000), status)
    assert.ok(Date.now() - started < 1000)
    assert.ok(queries.some((sql) => sql.includes('UNLISTEN')))
    assert.deepEqual(released, [true])
  })

  test('a worker reply that stalls is dropped at the request expiry, and close waits for it', async () => {
    const released: (boolean | undefined)[] = []
    const listener = Object.assign(new EventEmitter(), {
      query: () => Promise.resolve({ rows: [] }),
      release: () => {},
    })
    const replier = Object.assign(new EventEmitter(), {
      query: (sql: string) =>
        sql.includes('pg_notify') ? new Promise(() => {}) : Promise.resolve(),
      release: (destroy?: boolean) => {
        released.push(destroy)
      },
    })
    let connections = 0
    const pool = {
      connect: () => Promise.resolve(connections++ === 0 ? listener : replier),
    } as unknown as Pool
    const checkedAt = '2026-11-24T00:10:58.000Z'
    const worker = serveProviderStatusRequests(pool, binding, async () => ({
      claude: {
        state: 'not_saved',
        revision: '9f7a2b3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c',
        checked_at: checkedAt,
      },
      codex: { state: 'signed_in', checked_at: checkedAt, refreshing: false },
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const expiresAt = Date.now() + 400
    listener.emit('notification', {
      channel: STATUS_REQUEST_CHANNEL,
      payload: signed('request', {
        id: 'request-1',
        actor_id: binding.actorId,
        target_id: binding.targetId,
        target_context_id: binding.targetContextId,
        expires_at: expiresAt,
      }),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(released, [])
    await worker.close()
    // Closing waited for the stalled reply, which its expiry ended on a closed connection.
    assert.ok(Date.now() >= expiresAt - 5)
    assert.deepEqual(released, [true])
  })

  test('a request to read alone reaches the worker as its own read, never folded into another read in flight', async () => {
    const listener = Object.assign(new EventEmitter(), {
      query: () => Promise.resolve({ rows: [] }),
      release: () => {},
    })
    const replier = Object.assign(new EventEmitter(), {
      query: () => Promise.resolve({ rows: [] }),
      release: () => {},
    })
    let connections = 0
    const pool = {
      connect: () => Promise.resolve(connections++ === 0 ? listener : replier),
    } as unknown as Pool
    const checkedAt = '2026-11-24T00:10:58.000Z'
    const reads: boolean[] = []
    let finish!: () => void
    const worker = serveProviderStatusRequests(pool, binding, async (_budgetMs, alone) => {
      reads.push(alone)
      if (!alone) {
        await new Promise<void>((resolve) => (finish = resolve))
      }
      return {
        claude: { state: 'unknown', reason: 'vm_unreachable' },
        codex: { state: 'signed_in', checked_at: checkedAt, refreshing: false },
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const request = (id: string, alone: boolean | undefined) => {
      listener.emit('notification', {
        channel: STATUS_REQUEST_CHANNEL,
        payload: signed('request', {
          id,
          actor_id: binding.actorId,
          target_id: binding.targetId,
          target_context_id: binding.targetContextId,
          expires_at: Date.now() + 1000,
          ...(alone === undefined ? {} : { alone }),
        }),
      })
    }
    // A request may leave the flag out; a plain read is still in flight.
    request('plain', undefined)
    request('plain-2', false)
    request('alone', true)
    // A second one reads anew too: the first may predate a credential change.
    request('alone-2', true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(reads, [false, true, true])
    // A flag of the wrong type is refused unread.
    listener.emit('notification', {
      channel: STATUS_REQUEST_CHANNEL,
      payload: signed('request', {
        id: 'bad',
        actor_id: binding.actorId,
        target_id: binding.targetId,
        target_context_id: binding.targetContextId,
        expires_at: Date.now() + 1000,
        alone: 'true',
      }),
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(reads, [false, true, true])
    finish()
    await worker.close()
  })

  test('the API reuses a read for its window by the monotonic clock, whatever the wall clock does', async (t) => {
    // A worker with no VM bridge answers `not_configured`, which is reused like a known answer.
    const answer: DisplayProviderStatuses = {
      claude: { state: 'unknown', reason: 'not_configured' },
      codex: { state: 'unknown', reason: 'not_configured' },
    }
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify')) {
          const { id } = JSON.parse(params![1].slice(65)) as { id: string }
          const payload = signedReply(id, answer)
          setTimeout(
            () => client.emit('notification', { channel: STATUS_REPLY_CHANNEL, payload }),
            0,
          )
        }
        return Promise.resolve({ rows: [] })
      },
      release: () => {},
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool
    const config = { ...binding, profileId: 'synthetic-session/1' } as unknown as ProcessingConfig
    let wall = Date.parse('2026-11-24T06:00:00.000Z')
    let monotonic = 0
    useClock(t, { ...systemClock, wallNow: () => new Date(wall), now: () => monotonic })
    const source = workerStatusSource(pool, config, 5000)
    const first = await source()
    // The wall clock steps back an hour; the window still ends 5 s later by the monotonic clock.
    wall -= 3_600_000
    monotonic = 4999
    assert.strictEqual((await source()).readAt, first.readAt)
    monotonic = 5000
    const next = await source()
    assert.notStrictEqual(next.readAt, first.readAt)
    assert.strictEqual(next.readAt.getTime(), wall)
  })

  test('an answer that couldn’t read a provider is not reused, so trying again reaches the worker', async () => {
    const at = '2026-11-24T00:10:58.000Z'
    let answer: DisplayProviderStatuses = {
      claude: { state: 'not_saved', checked_at: at },
      codex: { state: 'unknown', reason: 'vm_unreachable' },
    }
    let asked = 0
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify')) {
          asked++
          const { id } = JSON.parse(params![1].slice(65)) as { id: string }
          const payload = signedReply(id, answer)
          setTimeout(
            () => client.emit('notification', { channel: STATUS_REPLY_CHANNEL, payload }),
            0,
          )
        }
        return Promise.resolve({ rows: [] })
      },
      release: () => {},
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool
    const config = { ...binding, profileId: 'shared-vm-agent/3' } as unknown as ProcessingConfig
    const source = workerStatusSource(pool, config, 5000)

    assert.strictEqual((await source()).statuses?.codex.state, 'unknown')
    // The VM is back within the window.
    answer = { ...answer, codex: { state: 'signed_in', checked_at: at, refreshing: false } }
    assert.strictEqual((await source()).statuses?.codex.state, 'signed_in')
    assert.strictEqual(asked, 2)
    // Control: a known answer is reused within the window.
    await source()
    assert.strictEqual(asked, 2)
  })

  test('the first API read after an invalidation asks the worker to read alone, and the next is plain again', async () => {
    const status: DisplayProviderStatuses = {
      claude: { state: 'not_saved', checked_at: '2026-11-24T00:10:58.000Z' },
      codex: { state: 'signed_in', checked_at: '2026-11-24T00:10:58.000Z', refreshing: false },
    }
    const asked: unknown[] = []
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify')) {
          const request = JSON.parse(params![1].slice(65)) as { id: string; alone?: boolean }
          asked.push(request.alone)
          setTimeout(() => {
            client.emit('notification', {
              channel: STATUS_REPLY_CHANNEL,
              payload: signedReply(request.id, status),
            })
          }, 0)
        }
        return Promise.resolve({ rows: [] })
      },
      release: () => {},
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool
    const config = { ...binding, profileId: 'shared-vm-agent/3' } as unknown as ProcessingConfig
    // No window, so every call reads the worker.
    const source = workerStatusSource(pool, config, 0)

    assert.deepEqual((await source()).statuses, status)
    source.invalidate?.()
    await source()
    await source()

    assert.deepEqual(asked, [false, true, false])
  })

  const checkedAt = '2026-11-24T00:10:58.000Z'
  const bridgeStatus = {
    claude: {
      state: 'not_saved' as const,
      revision: '9f7a2b3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c',
      checked_at: checkedAt,
    },
    codex: { state: 'signed_in' as const, checked_at: checkedAt, refreshing: false },
  }
  const expectedDisplayStatus = {
    claude: { state: 'not_saved' as const, checked_at: checkedAt },
    codex: { state: 'signed_in' as const, checked_at: checkedAt, refreshing: false },
  }

  async function flushMicrotasks(turns = 6) {
    for (let i = 0; i < turns; i += 1) {
      await Promise.resolve()
    }
  }

  test('worker floors fractional bridge budgets and refuses sub-1-ms work budgets', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const listener = Object.assign(new EventEmitter(), {
      query: () => Promise.resolve({ rows: [] }),
      release: () => {},
    })
    const sent: { channel: string; payload: string }[] = []
    const replier = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify') && params) {
          sent.push({ channel: params[0], payload: params[1] })
        }
        return Promise.resolve({ rows: [] })
      },
      release: () => {},
    })
    let connections = 0
    const pool = {
      connect: () => Promise.resolve(connections++ === 0 ? listener : replier),
    } as unknown as Pool
    const budgets: number[] = []
    const worker = serveProviderStatusRequests(pool, binding, async (budgetMs) => {
      budgets.push(budgetMs)
      return bridgeStatus
    })
    try {
      await flushMicrotasks()
      // Fractional work budget: 12.7 ms remaining after REPLY_MARGIN_MS -> floors to 12.
      listener.emit('notification', {
        channel: STATUS_REQUEST_CHANNEL,
        payload: signed('request', {
          id: 'fractional-ok',
          actor_id: binding.actorId,
          target_id: binding.targetId,
          target_context_id: binding.targetContextId,
          expires_at: manual.clock.epochMs() + REPLY_MARGIN_MS + 12.7,
        }),
      })
      // Sub-1-ms work budget: 0.9 ms remaining after REPLY_MARGIN_MS -> refused before calling bridge.
      listener.emit('notification', {
        channel: STATUS_REQUEST_CHANNEL,
        payload: signed('request', {
          id: 'sub-1ms-refused',
          actor_id: binding.actorId,
          target_id: binding.targetId,
          target_context_id: binding.targetContextId,
          expires_at: manual.clock.epochMs() + REPLY_MARGIN_MS + 0.9,
        }),
      })
      await flushMicrotasks(12)
      assert.deepEqual(budgets, [12])
      assert.equal(sent.length, 1)
      assert.equal((JSON.parse(sent[0].payload.slice(65)) as { id: string }).id, 'fractional-ok')
    } finally {
      await worker.close()
    }
  })

  test('an early-firing clock rearms and accepts a reply arriving just before the deadline', async (t) => {
    let now = 0
    let wall = 1_700_000_000_000
    const delays: number[] = []
    const pending: { id: number; fire: () => void }[] = []
    let nextId = 1
    useClock(t, {
      ...systemClock,
      now: () => now,
      epochMs: () => wall,
      wallNow: () => new Date(wall),
      after(ms, fire) {
        delays.push(ms)
        const id = nextId++
        pending.push({ id, fire })
        return () => {
          const index = pending.findIndex((item) => item.id === id)
          if (index >= 0) {
            pending.splice(index, 1)
          }
        }
      },
    })
    let requestId: string | undefined
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify') && params) {
          requestId = (JSON.parse(params[1].slice(65)) as { id: string }).id
        }
        return Promise.resolve({ rows: [] })
      },
      release: () => {},
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool

    const waiting = requestProviderStatus(pool, binding, 100.3)
    await flushMicrotasks()
    assert.ok(requestId)
    assert.equal(pending.length, 1)
    // Timer fires early at 99.5 ms (< 100.3 ms deadline); armDeadline must rearm rather than abort.
    now = 99.5
    wall += 99.5
    pending.shift()!.fire()
    await flushMicrotasks()
    assert.equal(pending.length, 1)
    // Reply arrives at 99.8 ms, still before the 100.3 ms deadline.
    now = 99.8
    client.emit('notification', {
      channel: STATUS_REPLY_CHANNEL,
      payload: signedReply(requestId, expectedDisplayStatus),
    })
    assert.deepEqual(await waiting, expectedDisplayStatus)
    // Initial arm rounds 100.3 -> 101, rearm rounds 0.8 -> 1, cleanup rounds 0.5 -> 1.
    assert.deepEqual(delays.slice(0, 2), [101, 1])
    assert.equal(pending.length, 0)
  })

  test('coalesced status requests enforce each waiter workDeadline independently', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const listener = Object.assign(new EventEmitter(), {
      query: () => Promise.resolve({ rows: [] }),
      release: () => {},
    })
    const sent: string[] = []
    const replier = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify') && params) {
          sent.push((JSON.parse(params[1].slice(65)) as { id: string }).id)
        }
        return Promise.resolve({ rows: [] })
      },
      release: () => {},
    })
    let connections = 0
    const pool = {
      connect: () => Promise.resolve(connections++ === 0 ? listener : replier),
    } as unknown as Pool
    let readCalls = 0
    const finishRead = deferred<typeof bridgeStatus>()
    const worker = serveProviderStatusRequests(pool, binding, () => {
      readCalls += 1
      return finishRead.promise
    })
    try {
      await flushMicrotasks()
      listener.emit('notification', {
        channel: STATUS_REQUEST_CHANNEL,
        payload: signed('request', {
          id: 'longer-waiter',
          actor_id: binding.actorId,
          target_id: binding.targetId,
          target_context_id: binding.targetContextId,
          expires_at: manual.clock.epochMs() + 1000,
        }),
      })
      listener.emit('notification', {
        channel: STATUS_REQUEST_CHANNEL,
        payload: signed('request', {
          id: 'shorter-waiter',
          actor_id: binding.actorId,
          target_id: binding.targetId,
          target_context_id: binding.targetContextId,
          expires_at: manual.clock.epochMs() + 300,
        }),
      })
      await flushMicrotasks()
      assert.equal(readCalls, 1)
      // Advance past shorter-waiter's workDeadline (300 - 150 = 150 ms), before longer-waiter's (850 ms).
      manual.advance(200)
      await flushMicrotasks()
      assert.deepEqual(sent, [])
      // Shared read finishes at 200 ms: longer waiter still gets the reply, shorter waiter does not.
      finishRead.resolve(bridgeStatus)
      await flushMicrotasks(12)
      assert.deepEqual(sent, ['longer-waiter'])
    } finally {
      await worker.close()
    }
  })

  test('wall jumps during checkout and UNLISTEN cleanup do not break requestProviderStatus', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const connectGate = deferred<PoolClient>()
    const unlistenGate = deferred<{ rows: unknown[] }>()
    const released: (boolean | undefined)[] = []
    let requestId: string | undefined
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('UNLISTEN')) {
          return unlistenGate.promise
        }
        if (sql.includes('pg_notify') && params) {
          requestId = (JSON.parse(params[1].slice(65)) as { id: string }).id
        }
        return Promise.resolve({ rows: [] })
      },
      release: (destroy?: boolean) => {
        released.push(destroy)
      },
    }) as unknown as PoolClient & EventEmitter
    const pool = { connect: () => connectGate.promise } as unknown as Pool

    const waiting = requestProviderStatus(pool, binding, 1000)
    // Wall jumps +10 s during pool checkout: monotonic deadline is untouched.
    manual.stepWall(10_000)
    connectGate.resolve(client)
    await flushMicrotasks()
    assert.ok(requestId)
    client.emit('notification', {
      channel: STATUS_REPLY_CHANNEL,
      payload: signedReply(requestId, expectedDisplayStatus),
    })
    await flushMicrotasks()
    // Wall jumps another +10 s during UNLISTEN cleanup: monotonic cleanup budget still holds.
    manual.stepWall(10_000)
    unlistenGate.resolve({ rows: [] })
    assert.deepEqual(await waiting, expectedDisplayStatus)
    assert.deepEqual(released, [undefined])
  })

  test('inbound work respects monotonic replyDeadline under backward wall step and sends within REPLY_MARGIN_MS', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const listener = Object.assign(new EventEmitter(), {
      query: () => Promise.resolve({ rows: [] }),
      release: () => {},
    })
    const sent: string[] = []
    const connectGates: ReturnType<typeof deferred<PoolClient>>[] = []
    const makeReplier = () =>
      Object.assign(new EventEmitter(), {
        query: (sql: string, params?: string[]) => {
          if (sql.includes('pg_notify') && params) {
            sent.push((JSON.parse(params[1].slice(65)) as { id: string }).id)
          }
          return Promise.resolve({ rows: [] })
        },
        release: () => {},
      }) as unknown as PoolClient
    let connections = 0
    const pool = {
      connect: () => {
        if (connections++ === 0) {
          return Promise.resolve(listener)
        }
        const gate = deferred<PoolClient>()
        connectGates.push(gate)
        return gate.promise
      },
    } as unknown as Pool
    const reads: ReturnType<typeof deferred<typeof bridgeStatus>>[] = []
    const worker = serveProviderStatusRequests(pool, binding, () => {
      const gate = deferred<typeof bridgeStatus>()
      reads.push(gate)
      return gate.promise
    })
    try {
      await flushMicrotasks()
      // Case 1: backward wall step during inbound work cannot extend monotonic replyDeadline.
      listener.emit('notification', {
        channel: STATUS_REQUEST_CHANNEL,
        payload: signed('request', {
          id: 'late-after-wall-back',
          actor_id: binding.actorId,
          target_id: binding.targetId,
          target_context_id: binding.targetContextId,
          expires_at: manual.clock.epochMs() + 500,
          alone: true,
        }),
      })
      await flushMicrotasks()
      manual.stepWall(-10_000)
      manual.advance(600)
      reads[0].resolve(bridgeStatus)
      await flushMicrotasks(12)
      assert.deepEqual(sent, [])

      // Case 2 (valid control): work finishes just before workDeadline and checkout finishes inside REPLY_MARGIN_MS.
      listener.emit('notification', {
        channel: STATUS_REQUEST_CHANNEL,
        payload: signed('request', {
          id: 'within-reply-margin',
          actor_id: binding.actorId,
          target_id: binding.targetId,
          target_context_id: binding.targetContextId,
          expires_at: manual.clock.epochMs() + 500,
          alone: true,
        }),
      })
      await flushMicrotasks()
      // Work finishes at 349 ms (1 ms before workDeadline = 350 ms).
      manual.advance(349)
      reads[1].resolve(bridgeStatus)
      await flushMicrotasks()
      assert.equal(connectGates.length, 1)
      // Reply checkout completes at 450 ms (inside the reserved 150 ms REPLY_MARGIN_MS, before 500 ms).
      manual.advance(101)
      connectGates[0].resolve(makeReplier())
      await flushMicrotasks(12)
      assert.deepEqual(sent, ['within-reply-margin'])
    } finally {
      await worker.close()
    }
  })

  test('notifyBefore refuses dispatch when stepNow crosses localDeadline even with backward stepWall', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const connectGate = deferred<PoolClient>()
    let notifyCalls = 0
    const released: (boolean | undefined)[] = []
    const client = Object.assign(new EventEmitter(), {
      query: () => {
        notifyCalls += 1
        return Promise.resolve({ rows: [] })
      },
      release: (destroy?: boolean) => {
        released.push(destroy)
      },
    }) as unknown as PoolClient
    const pool = { connect: () => connectGate.promise } as unknown as Pool

    const localDeadline = manual.clock.now() + 200
    const expiresAt = manual.clock.epochMs() + 200
    const sending = notifyBefore(pool, STATUS_REPLY_CHANNEL, 'payload', localDeadline, expiresAt)
    // Advance monotonic past localDeadline without firing timers, and step wall back so epochMs < expiresAt.
    manual.stepNow(250)
    manual.stepWall(-500)
    connectGate.resolve(client)
    assert.equal(await sending, false)
    assert.equal(notifyCalls, 0)
    assert.deepEqual(released, [undefined])
  })

  test('exchange refuses dispatch if LISTEN completes after stepNow crosses localDeadline', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const listenGate = deferred<{ rows: unknown[] }>()
    let notifyCalls = 0
    const released: (boolean | undefined)[] = []
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string) => {
        if (sql.includes('LISTEN')) {
          return listenGate.promise
        }
        if (sql.includes('pg_notify')) {
          notifyCalls += 1
        }
        return Promise.resolve({ rows: [] })
      },
      release: (destroy?: boolean) => {
        released.push(destroy)
      },
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool

    const waiting = requestProviderStatus(pool, binding, 200)
    await flushMicrotasks()
    manual.stepNow(250)
    listenGate.resolve({ rows: [] })
    assert.equal(await waiting, undefined)
    assert.equal(notifyCalls, 0)
    assert.deepEqual(released, [true])
  })

  test('exchange rejects a reply arriving at deadline before timer fires and accepts one just before', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    let requestId: string | undefined
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify') && params) {
          requestId = (JSON.parse(params[1].slice(65)) as { id: string }).id
        }
        return Promise.resolve({ rows: [] })
      },
      release: () => {},
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool

    // Valid control: reply arrives 1 ms before localDeadline.
    const timely = requestProviderStatus(pool, binding, 200)
    await flushMicrotasks()
    manual.stepNow(199)
    client.emit('notification', {
      channel: STATUS_REPLY_CHANNEL,
      payload: signedReply(requestId!, expectedDisplayStatus),
    })
    assert.deepEqual(await timely, expectedDisplayStatus)

    // At-deadline reply arriving before timer fires is ignored.
    requestId = undefined
    const late = requestProviderStatus(pool, binding, 200)
    await flushMicrotasks()
    manual.stepNow(200)
    client.emit('notification', {
      channel: STATUS_REPLY_CHANNEL,
      payload: signedReply(requestId!, expectedDisplayStatus),
    })
    manual.advance(1)
    assert.equal(await late, undefined)
  })

  test('exchange preserves a timely reply delivered while pg_notify is still pending', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)

    // Case 1: pg_notify settles in time after the reply notification arrives.
    const notifyGate1 = deferred<{ rows: unknown[] }>()
    const released1: (boolean | undefined)[] = []
    let requestId1: string | undefined
    const client1 = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify') && params) {
          requestId1 = (JSON.parse(params[1].slice(65)) as { id: string }).id
          return notifyGate1.promise
        }
        return Promise.resolve({ rows: [] })
      },
      release: (destroy?: boolean) => {
        released1.push(destroy)
      },
    })
    const waiting1 = requestProviderStatus(
      { connect: () => Promise.resolve(client1) } as unknown as Pool,
      binding,
      500,
    )
    await flushMicrotasks()
    assert.ok(requestId1)
    client1.emit('notification', {
      channel: STATUS_REPLY_CHANNEL,
      payload: signedReply(requestId1, expectedDisplayStatus),
    })
    await flushMicrotasks()
    notifyGate1.resolve({ rows: [] })
    assert.deepEqual(await waiting1, expectedDisplayStatus)
    assert.deepEqual(released1, [undefined])

    // Case 2: pg_notify stalls past deadline after a timely reply -> reply preserved, connection discarded.
    const released2: (boolean | undefined)[] = []
    let requestId2: string | undefined
    const client2 = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('pg_notify') && params) {
          requestId2 = (JSON.parse(params[1].slice(65)) as { id: string }).id
          return new Promise(() => {})
        }
        return Promise.resolve({ rows: [] })
      },
      release: (destroy?: boolean) => {
        released2.push(destroy)
      },
    })
    const waiting2 = requestProviderStatus(
      { connect: () => Promise.resolve(client2) } as unknown as Pool,
      binding,
      500,
    )
    await flushMicrotasks()
    assert.ok(requestId2)
    client2.emit('notification', {
      channel: STATUS_REPLY_CHANNEL,
      payload: signedReply(requestId2, expectedDisplayStatus),
    })
    await flushMicrotasks()
    manual.advance(500)
    assert.deepEqual(await waiting2, expectedDisplayStatus)
    assert.deepEqual(released2, [true])
  })

  test('exchange discards connection when UNLISTEN settles after stepNow crosses cleanup deadline', async (t) => {
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    const unlistenGate = deferred<{ rows: unknown[] }>()
    const released: (boolean | undefined)[] = []
    let requestId: string | undefined
    const client = Object.assign(new EventEmitter(), {
      query: (sql: string, params?: string[]) => {
        if (sql.includes('UNLISTEN')) {
          return unlistenGate.promise
        }
        if (sql.includes('pg_notify') && params) {
          requestId = (JSON.parse(params[1].slice(65)) as { id: string }).id
        }
        return Promise.resolve({ rows: [] })
      },
      release: (destroy?: boolean) => {
        released.push(destroy)
      },
    })
    const pool = { connect: () => Promise.resolve(client) } as unknown as Pool

    const waiting = requestProviderStatus(pool, binding, 1000)
    await flushMicrotasks()
    assert.ok(requestId)
    client.emit('notification', {
      channel: STATUS_REPLY_CHANNEL,
      payload: signedReply(requestId, expectedDisplayStatus),
    })
    await flushMicrotasks()
    // Cross the 250 ms cleanup deadline without firing the timer, then resolve UNLISTEN.
    manual.stepNow(300)
    unlistenGate.resolve({ rows: [] })
    assert.deepEqual(await waiting, expectedDisplayStatus)
    assert.deepEqual(released, [true])
  })
})
