import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'

describe('fourth-effects-plan-migration', () => {
  const MIGRATION = '0133_drop_fourth_effects_plan.sql'
  const OWNED = { origin: 'http://127.0.0.1:4399', capability: 'owned-fake-effects' }
  const EXTERNAL = { origin: 'https://inventory.example', capability: 'inventree-effects' }

  /** A database as deployed before the migration, with one owned or designated target. */
  async function earlierDatabase(t: TestContext, designated = false) {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, MIGRATION)
    const identity = await seedAuthority(db.pool)
    if (designated) {
      await db.pool.query(`UPDATE target SET profile='designated-inventree' WHERE id=$1`, [
        identity.target,
      ])
    }
    const { origin, capability } = designated ? EXTERNAL : OWNED
    /** Commits a deployment of effects plan `plan` under the capability's own `version`. */
    const deploy = (plan: 4 | 5, version: number = plan) =>
      transaction(db.pool, async (client) => {
        const id = randomUUID()
        const { target, context } = identity
        await client.query(
          `INSERT INTO executor_deployment(id,epoch,target_id,context_id,origin,continuity,build,capability)
           VALUES($1,$2,$3,$4,$5,'migration-fixture',$6,$7)`,
          [
            id,
            randomUUID(),
            target,
            context,
            origin,
            `bench-effects/${plan}`,
            `${capability}/${version}`,
          ],
        )
        if (designated) {
          await client.query(
            `INSERT INTO deployment_designation(deployment_id,target_id,context_id,kind,label,writer_username,writer_user_id,api_version)
             VALUES($1,$2,$3,'external','Bench stock','intake-writer','7',510)`,
            [id, target, context],
          )
        }
        return id
      })
    const read = async (sql: string) => (await db.pool.query(sql)).rows
    const deployments = () => read('SELECT id,capability FROM executor_deployment')
    const applied = () => read(`SELECT 1 FROM schema_migration WHERE name='${MIGRATION}'`)
    return { pool: db.pool, identity, deploy, deployments, applied }
  }

  test('a /4 deployment goes, and its target can have a /5 one, which alone is taken', async (t) => {
    const { pool, deploy, deployments } = await earlierDatabase(t)
    await deploy(4)

    await migrate(pool)

    assert.isEmpty(await deployments())
    await expect(deploy(4)).rejects.toThrow('executor_deployment_capability_check')
    const id = await deploy(5)
    assert.deepEqual(await deployments(), [{ id, capability: 'owned-fake-effects/5' }])
    await expect(pool.query('DELETE FROM executor_deployment')).rejects.toThrow()
  })

  test('/5 deployments are kept, owned and designated', async (t) => {
    for (const designated of [false, true]) {
      const { pool, deploy, deployments } = await earlierDatabase(t, designated)
      await deploy(5, designated ? 2 : 5)
      const before = await deployments()
      assert.lengthOf(before, 1)

      await migrate(pool)

      assert.deepEqual(await deployments(), before)
    }
  })

  test('a designated server’s earlier deployment refuses the migration, and is left as it is', async (t) => {
    const { pool, deploy, deployments, applied } = await earlierDatabase(t, true)
    const id = await deploy(4, 1)

    await expect(migrate(pool)).rejects.toThrow('executor_deployment_capability_check')

    assert.deepEqual(await deployments(), [{ id, capability: 'inventree-effects/1' }])
    assert.isEmpty(await applied())
  })

  test('a /4 deployment an approval still names refuses the migration, changing nothing', async (t) => {
    const { pool, identity, deploy, deployments, applied } = await earlierDatabase(t)
    const id = await deploy(4)
    await transaction(pool, async (client) => {
      // The rest of what the approval names doesn't matter to what refuses.
      await client.query('SET LOCAL session_replication_role = replica')
      await client.query(
        `INSERT INTO executor_approval(id,preparation_id,actor_id,deployment_id,target_id,context_id,
           source_id,original_key,plan_bytes,plan_digest)
         VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,$3,$4,gen_random_uuid(),gen_random_uuid(),$5,$6)`,
        [
          identity.actor,
          id,
          identity.target,
          identity.context,
          Buffer.from('{}'),
          Buffer.alloc(32),
        ],
      )
    })

    await expect(migrate(pool)).rejects.toThrow('executor_approval')

    assert.deepEqual(await deployments(), [{ id, capability: 'owned-fake-effects/4' }])
    assert.isEmpty(await applied())
  })
})
