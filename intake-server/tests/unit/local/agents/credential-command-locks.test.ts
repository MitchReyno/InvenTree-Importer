import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { commandLocks } from '#/agents/credential-commands.ts'
import type { CommandScope } from '#/db/authority.ts'

/** A lock pool whose sessions record releases and can fail their unlock. */
function lockPool(failUnlock = false) {
  const sessions: { client: EventEmitter; releases: number }[] = []
  const pool = {
    connect: async () => {
      const session = { client: new EventEmitter(), releases: 0 }
      Object.assign(session.client, {
        query: async (sql: string) => {
          if (failUnlock && sql.includes('pg_advisory_unlock')) {
            throw new Error('statement failed')
          }
          return { rows: [{ locked: true }] }
        },
        release: () => {
          session.releases += 1
        },
      })
      sessions.push(session)
      return session.client
    },
  } as unknown as Pool
  return { pool, sessions }
}

const scope = (): CommandScope => ({
  actorId: '10000000-0000-4000-8000-000000000001',
  action: 'agent_credential',
  resourceKey: 'claude',
  key: randomUUID(),
})

test('a lock session lost during the work is reported to it, and replaced for the next', async () => {
  const { pool, sessions } = lockPool()
  const locks = commandLocks(pool)
  const seen = await locks.hold(scope(), async (held) => {
    const before = held()
    sessions[0].client.emit('error', new Error('terminated'))
    return [before, held()]
  })
  assert.deepEqual(seen, [true, false])
  assert.equal(sessions[0].releases, 1)
  await locks.hold(scope(), async (held) => assert.ok(held()))
  assert.equal(sessions.length, 2)
  await locks.close()
  assert.deepEqual(
    sessions.map((session) => session.releases),
    [1, 1],
  )
})

test('a failed unlock drops its session once, and the next command opens another', async () => {
  const { pool, sessions } = lockPool(true)
  const locks = commandLocks(pool)
  assert.equal(await locks.hold(scope(), async () => 'done'), 'done')
  // The connection also reports its failure after the unlock was refused.
  sessions[0].client.emit('error', new Error('terminated'))
  assert.equal(sessions[0].releases, 1)
  await locks.hold(scope(), async () => {})
  assert.equal(sessions.length, 2)
  await locks.close()
  assert.equal(sessions[0].releases, 1)
})
