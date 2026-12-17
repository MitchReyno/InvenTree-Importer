import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { commandLocks } from './credential-commands.service.ts'
import type { CommandScope } from '#/db/authority.ts'

useSystemClock()

describe('credential-command-locks', () => {
  /** A lock pool whose unlock can fail; each client is one lock session. */
  function lockPool(failUnlock = false) {
    const fake = fakePool([
      { match: 'pg_try_advisory_lock', reply: () => [{ locked: true }] },
      {
        match: 'pg_advisory_unlock',
        reply: () => {
          if (failUnlock) {
            throw new Error('statement failed')
          }
          return [{ pg_advisory_unlock: true }]
        },
      },
    ])
    const releasesOf = (client: number) =>
      fake.releases.filter((release) => release.client === client).length
    return { pool: fake.pool, sessions: fake.clients, releasesOf }
  }

  const scope = (): CommandScope => ({
    actorId: '10000000-0000-4000-8000-000000000001',
    action: 'agent_credential',
    resourceKey: 'claude',
    key: randomUUID(),
  })

  test('a lock session lost during the work is reported to it, and replaced for the next', async () => {
    const { pool, sessions, releasesOf } = lockPool()
    const locks = commandLocks(pool)
    const seen = await locks.hold(scope(), async (held) => {
      const before = held()
      sessions[0].emit('error', new Error('terminated'))
      return [before, held()]
    })
    assert.deepEqual(seen, [true, false])
    assert.strictEqual(releasesOf(0), 1)
    await locks.hold(scope(), async (held) => assert.ok(held()))
    assert.strictEqual(sessions.length, 2)
    await locks.close()
    assert.deepEqual([releasesOf(0), releasesOf(1)], [1, 1])
  })

  test('a failed unlock drops its session once, and the next command opens another', async () => {
    const { pool, sessions, releasesOf } = lockPool(true)
    const locks = commandLocks(pool)
    assert.strictEqual(await locks.hold(scope(), async () => 'done'), 'done')
    // The connection also reports its failure after the unlock was refused.
    sessions[0].emit('error', new Error('terminated'))
    assert.strictEqual(releasesOf(0), 1)
    await locks.hold(scope(), async () => {})
    assert.strictEqual(sessions.length, 2)
    await locks.close()
    assert.strictEqual(releasesOf(0), 1)
  })
})
