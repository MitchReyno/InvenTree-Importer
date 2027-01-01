import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { assert, describe, expect, test } from 'vitest'
import { prepareFakeInventory, startFakeInventory } from './fake-inventory.ts'

useSystemClock()

describe('fake-inventory', () => {
  test('the mock starts on the tables it made, and refuses ones from before each record had one', async () => {
    const db = await isolatedDatabase()
    try {
      const origin = await prepareFakeInventory(db.pool)
      const seeded = async () =>
        (await db.pool.query('SELECT pk FROM fake_part')).rows.map((row) => row.pk)

      await db.pool.query('CREATE TABLE fake_match_part (pk bigint PRIMARY KEY)')
      await expect(startFakeInventory(db.pool, origin)).rejects.toThrow(/^mock_inventory_outdated$/)
      assert.deepEqual(await seeded(), [])

      await db.pool.query('DROP TABLE fake_match_part')
      const fake = await startFakeInventory(db.pool, origin)
      await fake.close()
      assert.deepEqual(await seeded(), ['29'])
    } finally {
      await db.dispose()
    }
  })
})
