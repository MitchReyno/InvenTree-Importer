import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { PoolClient } from 'pg'
import { transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'

describe('fifth-effects-migration', () => {
  const MIGRATION = '0092_fifth_effects.sql'
  const EXTERNAL = 'https://inventory.example'
  const OWNED = 'http://127.0.0.1:4399'

  interface Deployment {
    origin: string
    capability: string
    build: string
  }
  const OWNED_FIFTH = {
    origin: OWNED,
    capability: 'owned-fake-effects/5',
    build: 'bench-effects/5',
  }
  const SECOND = {
    origin: EXTERNAL,
    capability: 'inventree-effects/2',
    build: 'bench-effects/5',
  }

  /** A migrated database with one target, designated or owned. */
  async function database(t: TestContext, designated: boolean, migrated = true) {
    const db = await isolatedDatabase({ migrate: migrated })
    testCleanup(t).after(() => db.dispose())
    if (!migrated) {
      await migrateBefore(db.pool, MIGRATION)
    }
    const identity = await seedAuthority(db.pool, { profile: 'owned-disposable' })
    if (designated) {
      await db.pool.query(`UPDATE target SET profile='designated-inventree' WHERE id=$1`, [
        identity.target,
      ])
    }

    async function insert(client: PoolClient, deployment: Deployment) {
      const id = randomUUID()
      await client.query(
        `INSERT INTO executor_deployment(id,epoch,target_id,context_id,origin,continuity,build,capability)
         VALUES($1,$2,$3,$4,$5,'migration-fixture',$6,$7)`,
        [
          id,
          randomUUID(),
          identity.target,
          identity.context,
          deployment.origin,
          deployment.build,
          deployment.capability,
        ],
      )
      return id
    }
    /** Commits a deployment, with a designation naming it when `kind` is given. */
    const deploy = (deployment: Deployment, kind?: 'local' | 'external') =>
      transaction(db.pool, async (client) => {
        const id = await insert(client, deployment)
        if (kind) {
          await client.query(
            `INSERT INTO deployment_designation(deployment_id,target_id,context_id,kind,label,writer_username,writer_user_id,api_version)
             VALUES($1,$2,$3,$4,'Bench stock','intake-writer','7',510)`,
            [id, identity.target, identity.context, kind],
          )
        }
        return id
      })
    return { pool: db.pool, deploy }
  }

  test('an owned /5 deployment commits only on its own build', async (t) => {
    const { deploy } = await database(t, false)

    await expect(deploy({ ...OWNED_FIFTH, build: 'bench-effects/4' })).rejects.toThrow(
      /executor_deployment_owned_fifth_build/,
    )
    await expect(deploy(OWNED_FIFTH, 'external')).rejects.toThrow(/designation_deployment_mismatch/)
    assert.isString(await deploy(OWNED_FIFTH))
    await expect(deploy(SECOND)).rejects.toThrow(/deployment_target_profile_mismatch/)
  })

  test('the second designated capability commits only as the first does', async (t) => {
    const { deploy } = await database(t, true)

    await expect(deploy({ ...SECOND, build: 'bench-effects/4' }, 'external')).rejects.toThrow(
      /executor_deployment_designated_second_build/,
    )
    await expect(deploy(SECOND)).rejects.toThrow(/designated_deployment_without_designation/)
    await expect(deploy(SECOND, 'local')).rejects.toThrow(/designation_deployment_mismatch/)
    await expect(deploy(OWNED_FIFTH)).rejects.toThrow(/deployment_target_profile_mismatch/)
    for (const origin of [`${EXTERNAL}/`, `${EXTERNAL}:443`, 'http://inventory.example', OWNED]) {
      await expect(deploy({ ...SECOND, origin }, 'external'), origin).rejects.toThrow(
        /deployment_origin_not_canonical/,
      )
    }
    assert.isString(await deploy(SECOND, 'external'))
  })

  test('/4 deployments behave as before, and one made earlier is kept', async (t) => {
    const first = { origin: EXTERNAL, capability: 'inventree-effects/1', build: 'bench-effects/4' }
    const { pool, deploy } = await database(t, true, false)
    await expect(deploy(SECOND, 'external')).rejects.toThrow()
    const kept = await deploy(first, 'external')

    await migrate(pool)

    const { rows } = await pool.query('SELECT id,build,capability FROM executor_deployment')
    assert.deepEqual(rows, [{ id: kept, build: first.build, capability: first.capability }])

    const fresh = await database(t, true)
    await expect(fresh.deploy({ ...first, build: 'bench-effects/5' }, 'external')).rejects.toThrow(
      /executor_deployment_designated_build/,
    )
    await expect(fresh.deploy(first)).rejects.toThrow(/designated_deployment_without_designation/)
    assert.isString(await fresh.deploy(first, 'external'))

    const owned = await database(t, false)
    await expect(owned.deploy(first, 'external')).rejects.toThrow(
      /deployment_target_profile_mismatch/,
    )
    const fourth = { origin: OWNED, capability: 'owned-fake-effects/4', build: 'bench-effects/4' }
    assert.isString(await owned.deploy(fourth))
  })
})
