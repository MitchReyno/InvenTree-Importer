import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'

describe('earlier-plans-migration', () => {
  const MIGRATION = '0130_drop_earlier_plans.sql'
  const ORIGIN = 'http://127.0.0.1:4399'
  const THIRD = ['bench-effects/3', 'owned-fake-effects/3'] as const
  const FOURTH = ['bench-effects/4', 'owned-fake-effects/4'] as const
  const FIFTH = ['bench-effects/5', 'owned-fake-effects/5'] as const

  /** A database as deployed before the migration, whose target's claim directory is bound. */
  async function earlierDatabase(t: TestContext) {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, MIGRATION)
    const identity = await seedAuthority(db.pool)
    await db.pool.query(
      `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,'/gate')`,
      [identity.target],
    )
    const deploy = async ([build, capability]: readonly [string, string], origin = ORIGIN) => {
      const id = randomUUID()
      await db.pool.query(
        `INSERT INTO executor_deployment(id,epoch,target_id,context_id,origin,continuity,build,capability)
         VALUES($1,$2,$3,$4,$5,'migration-fixture',$6,$7)`,
        [id, randomUUID(), identity.target, identity.context, origin, build, capability],
      )
      return id
    }
    const read = async (sql: string) => (await db.pool.query(sql)).rows
    const held = async () => ({
      deployments: await read('SELECT id,capability FROM executor_deployment ORDER BY capability'),
      claims: await read('SELECT target_id,claim_root,bound_at FROM executor_target_claim'),
      origins: await read('SELECT listener,target_id FROM executor_origin_target'),
    })
    return { pool: db.pool, identity, deploy, held, read }
  }

  const journalTables = `SELECT count(*)::int AS count FROM pg_tables
    WHERE schemaname='public' AND (tablename LIKE 'executor_attachment%' OR tablename IN
      ('executor_intent','executor_result','executor_effect','executor_verification','executor_recovery'))`

  test('a retired deployment goes, and the other keeps its target’s claim and origin', async (t) => {
    const { pool, deploy, held, read } = await earlierDatabase(t)
    await deploy(THIRD)
    const kept = await deploy(FOURTH)
    const before = await held()
    assert.lengthOf(before.deployments, 2)
    assert.deepEqual(await read(journalTables), [{ count: 11 }])

    await migrate(pool)

    assert.deepEqual(await held(), {
      ...before,
      deployments: [{ id: kept, capability: FOURTH[1] }],
    })
    assert.deepEqual(await read(journalTables), [{ count: 0 }])
    await expect(pool.query('DELETE FROM executor_deployment')).rejects.toThrow()
  })

  test('a target has one deployment, of a capability that stays', async (t) => {
    const { pool, deploy } = await earlierDatabase(t)
    await migrate(pool)

    await expect(deploy(THIRD)).rejects.toThrow('executor_deployment_capability_check')
    await deploy(FIFTH)
    await expect(deploy(FOURTH, 'http://127.0.0.1:4398')).rejects.toThrow(
      'executor_deployment_target',
    )
  })

  test('a retired deployment something still names refuses the migration, changing nothing', async (t) => {
    const empty = Buffer.from('{}')
    const digest = Buffer.alloc(32)
    for (const [name, insert] of [
      [
        'executor_approval',
        `INSERT INTO executor_approval(id,preparation_id,actor_id,deployment_id,target_id,context_id,
           source_id,original_key,plan_bytes,plan_digest)
         VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,$3,$4,gen_random_uuid(),gen_random_uuid(),$5,$6)`,
      ],
      [
        'manual_prepare_command',
        `INSERT INTO manual_prepare_command(id,batch_id,actor_id,deployment_id,target_id,context_id,
           dependency_bytes,dependency_digest,review_bytes,review_digest)
         VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,$3,$4,$5,$6,$5,$6)`,
      ],
    ] as const) {
      const { pool, identity, deploy, held, read } = await earlierDatabase(t)
      const retired = await deploy(THIRD)
      await deploy(FOURTH)
      await transaction(pool, async (client) => {
        // The rest of what the row names doesn't matter to what refuses.
        await client.query('SET LOCAL session_replication_role = replica')
        const { actor, target, context } = identity
        await client.query(insert, [actor, retired, target, context, empty, digest])
      })
      const before = await held()

      await expect(migrate(pool), name).rejects.toThrow(name)

      assert.deepEqual(await held(), before, name)
      assert.deepEqual(await read(journalTables), [{ count: 11 }], name)
      assert.lengthOf(await read(`SELECT 1 FROM schema_migration WHERE name='${MIGRATION}'`), 0)
    }
  })
})
