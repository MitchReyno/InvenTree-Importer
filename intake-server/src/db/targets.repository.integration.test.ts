import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { transaction } from './database.ts'
import {
  insertTarget,
  lockTargetRevision,
  selectTargetContext,
  selectTargetOnContext,
  updateTargetProfile,
} from './targets.repository.ts'

useSystemClock()

describe('targets.repository', () => {
  test('a target is saved on a context of its own, and is found only on that one', async () => {
    const db = await isolatedDatabase()
    try {
      const { target, context } = await seedAuthority(db.pool, { profile: 'owned-disposable' })

      assert.deepEqual(await selectTargetContext(db.pool, target), [{ context }])
      assert.strictEqual((await selectTargetOnContext(db.pool, target, context)).rowCount, 1)
      assert.strictEqual((await selectTargetOnContext(db.pool, target, randomUUID())).rowCount, 0)

      await transaction(db.pool, async (client) => {
        assert.deepEqual(await lockTargetRevision(client, target), [{ revision: 1n }])
        await updateTargetProfile(client, target, 'designated-inventree')
      })
      const stored = await db.pool.query('SELECT profile FROM target WHERE id=$1', [target])
      assert.deepEqual(stored.rows, [{ profile: 'designated-inventree' }])
    } finally {
      await db.dispose()
    }
  })

  test('a target whose context was never added is refused when it is committed', async () => {
    const db = await isolatedDatabase()
    try {
      const target = { id: randomUUID(), contextId: randomUUID(), profile: 'owned-disposable' }

      await expect(
        transaction(db.pool, (client) => insertTarget(client, target)),
      ).rejects.toMatchObject({ code: '23503' })
      assert.deepEqual(await selectTargetContext(db.pool, target.id), [])
    } finally {
      await db.dispose()
    }
  })
})
