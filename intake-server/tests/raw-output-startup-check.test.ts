import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { PoolClient } from 'pg'
import { rawOutputConnectionAvailable } from '#/agents/raw-output-storage.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'

test('a startup check cut at its deadline waits for its borrowed connection to end', async (t) => {
  t.after(rawOutputEvents.useWriter((_line, done) => done(true)))
  let released = false
  const client = Object.assign(new EventEmitter(), {
    // A query the server never answers.
    query: () => new Promise(() => undefined),
    release: () => {
      released = true
    },
  })
  const pool = { connect: async () => client as unknown as PoolClient, options: {} }
  let done = false
  const checking = rawOutputConnectionAvailable(pool).then((room) => {
    done = true
    return room
  })
  // Past the 2 s deadline the connection is released as broken, but hasn't ended yet.
  await new Promise((resolve) => setTimeout(resolve, 2300))
  assert.equal(released, true)
  assert.equal(done, false)
  client.emit('end')
  assert.equal(await checking, false)
})
