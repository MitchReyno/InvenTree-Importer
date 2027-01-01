import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { migrate } from '#/operations/migrate.service.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'

describe('inventory-model-migration', () => {
  const MIGRATION = '0131_drop_inventory_model.sql'
  const EXAMINE = { provider: 'claude', model: 'opus', effort: 'high' }

  test('a saved Inventory model goes and everything else stays', async (t) => {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, MIGRATION)
    const { actor, target, context } = await seedAuthority(db.pool)
    await db.pool.query(
      `INSERT INTO agent_settings(actor_id,target_id,target_context_id,revision,stage_selections)
       VALUES($1,$2,$3,7,$4)`,
      [
        actor,
        target,
        context,
        { examine: EXAMINE, inventory: { provider: 'codex', model: 'gpt-6.1-sol' } },
      ],
    )
    const settings = async () => (await db.pool.query('SELECT * FROM agent_settings')).rows
    const [before] = await settings()

    await migrate(db.pool)

    assert.deepEqual(await settings(), [{ ...before, stage_selections: { examine: EXAMINE } }])
  })
})
