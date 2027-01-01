import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Pool } from 'pg'
import { prewarm, relax, restoreIdleExpiry } from '#/db/database.ts'

useSystemClock()

describe('database.db-prewarm', () => {
  /** A pool whose clients connect when the test says, each an emitter that can drop. */
  function fakePool() {
    const clients: (EventEmitter & { release: (broken?: boolean) => void; released?: boolean })[] =
      []
    const pending: (() => void)[] = []
    const pool = {
      totalCount: 0,
      idleCount: 0,
      connect: () =>
        new Promise((resolve) => {
          pending.push(() => {
            const client = Object.assign(new EventEmitter(), {
              release(this: { released?: boolean }) {
                this.released = true
              },
            })
            clients.push(client)
            resolve(client)
          })
        }),
    }
    return { pool: pool as unknown as Pool, clients, pending }
  }

  test('a client that drops while others are still dialing fails the warmup, without an unhandled error', async () => {
    const { pool, clients, pending } = fakePool()
    const warming = prewarm(pool, 2)
    pending.shift()!()
    await new Promise((resolve) => setImmediate(resolve))
    // The first client drops while the second still dials; with no listener this would throw.
    clients[0]!.emit('error', new Error('server closed the connection'))
    pending.shift()!()
    let settled = false
    void warming
      .catch(() => undefined)
      .finally(() => {
        settled = true
      })
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The warmup waits until each connection it gives back has ended.
    assert.strictEqual(settled, false)
    for (const client of clients) {
      client.emit('end')
    }
    await expect(warming).rejects.toThrow(/server closed the connection/)
    assert.ok(clients.every((client) => client.released))
  })

  /** A pool holding `count` idle clients that end only when the test says, as pg-pool keeps them. */
  function idlePool(count: number) {
    const ends: (() => void)[] = []
    const clients = Array.from({ length: count }, () => new EventEmitter())
    let connects = 0
    const pool = {
      options: { idleTimeoutMillis: 0 },
      _idle: clients.map((client) => ({ client })),
      _remove(client: EventEmitter) {
        ends.push(() => client.emit('end'))
      },
      connect: async () => {
        connects += 1
        throw new Error('relax must not check a client out')
      },
    }
    return { pool, ends, clients, connects: () => connects }
  }

  test('relaxing a pool waits for each idle connection to end, and never checks one out', async () => {
    const { pool, ends, connects } = idlePool(2)
    let done = false
    const relaxing = relax(pool as unknown as Pool, 5000).then(() => {
      done = true
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The first connection hasn't ended: nothing goes on, and the second isn't touched yet.
    assert.strictEqual(done, false)
    assert.strictEqual(ends.length, 1)
    ends[0]!()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.strictEqual(done, false)
    ends[1]!()
    await relaxing
    assert.strictEqual(pool.options.idleTimeoutMillis, 5000)
    assert.strictEqual(connects(), 0)
  })

  test('an error while a connection closes does not end the wait for it', async () => {
    const { pool, ends, clients } = idlePool(1)
    let done = false
    const relaxing = relax(pool as unknown as Pool, 5000).then(() => {
      done = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    clients[0]!.emit('error', new Error('terminating connection'))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.strictEqual(done, false)
    ends[0]!()
    await relaxing
  })

  test('relaxing a live pool never closes a client someone checked out while it waited', async () => {
    const { pool, ends, clients } = idlePool(2)
    const removed: EventEmitter[] = []
    const remove = pool._remove.bind(pool)
    pool._remove = (client: EventEmitter) => {
      removed.push(client)
      remove(client)
    }
    const relaxing = relax(pool as unknown as Pool, 5000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    // While the first close is held open, a turn checks out the second client.
    pool._idle = pool._idle.filter((item) => item.client !== clients[1])
    ends[0]!()
    await relaxing
    assert.deepEqual(removed, [clients[0]])
  })

  test('restoring idle expiry closes clients left idle, later, and never one checked out', async () => {
    const clients = [new EventEmitter(), new EventEmitter()]
    const removed: EventEmitter[] = []
    const pool = {
      options: { idleTimeoutMillis: 0 },
      _idle: clients.map((client) => ({ client, timeoutId: undefined as unknown })),
      _remove(client: EventEmitter, callback?: () => void) {
        removed.push(client)
        this._idle = this._idle.filter((item) => item.client !== client)
        callback?.()
      },
      _pulseQueue() {},
    }
    restoreIdleExpiry(pool as unknown as Pool, 30)
    // Nothing is closed at once.
    assert.deepEqual(removed, [])
    // A turn checks out the second client before its timer fires, as pg-pool does.
    const taken = pool._idle.pop()!
    clearTimeout(taken.timeoutId as ReturnType<typeof setTimeout>)
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.deepEqual(removed, [clients[0]])
    assert.strictEqual(pool.options.idleTimeoutMillis, 30)
  })
})
