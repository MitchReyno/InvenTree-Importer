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
  let settled = false
  void warming
    .catch(() => undefined)
    .finally(() => {
      settled = true
    })
  await new Promise((resolve) => setTimeout(resolve, 50))
  // The warmup waits until each connection it gives back has ended.
  assert.equal(settled, false)
  for (const client of clients) {
    client.emit('end')
  }
  await assert.rejects(warming, /server closed the connection/)
  assert.ok(clients.every((client) => client.released))
})

test('relaxing a pool waits for each closed connection to end before going on', async () => {
  const ends: (() => void)[] = []
  let idle = 2
  const pool = {
    options: { idleTimeoutMillis: 0 },
    get idleCount() {
      return idle
    },
    connect: async () => {
      idle -= 1
      const client = Object.assign(new EventEmitter(), {
        // The socket ends only when the test says.
        release: () => ends.push(() => client.emit('end')),
      })
      return client
    },
  }
  let done = false
  const relaxing = relax(pool as unknown as Pool, 5000).then(() => {
    done = true
  })
  await new Promise((resolve) => setTimeout(resolve, 50))
  // The first connection hasn't ended: nothing goes on, and the second isn't touched yet.
  assert.equal(done, false)
  assert.equal(ends.length, 1)
  ends[0]!()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(done, false)
  ends[1]!()
  await relaxing
  assert.equal(pool.options.idleTimeoutMillis, 5000)
})
