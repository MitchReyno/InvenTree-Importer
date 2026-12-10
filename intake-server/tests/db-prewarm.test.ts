import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Pool } from 'pg'
import { prewarm, relax } from '#/db/database.ts'

/** A pool whose clients connect when the test says, each an emitter that can drop. */
function fakePool() {
  const clients: (EventEmitter & { release: (broken?: boolean) => void; released?: boolean })[] = []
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
  await assert.rejects(warming, /server closed the connection/)
  assert.ok(clients.every((client) => client.released))
})

test('relaxing a pool closes its idle connections and restores its idle timeout', async () => {
  const closed: boolean[] = []
  let idle = 3
  const pool = {
    options: { idleTimeoutMillis: 0 },
    get idleCount() {
      return idle
    },
    connect: async () => {
      idle -= 1
      return { release: (broken?: boolean) => closed.push(Boolean(broken)) }
    },
  }
  await relax(pool as unknown as Pool, 5000)
  assert.equal(pool.options.idleTimeoutMillis, 5000)
  assert.deepEqual(closed, [true, true, true])
})
