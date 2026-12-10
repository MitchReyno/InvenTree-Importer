import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Pool } from 'pg'
import { prewarm } from '#/db/database.ts'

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
