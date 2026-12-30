import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool, PoolClient } from 'pg'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import {
  boundClaimRoot,
  insertDesignatedTargetClaim,
  selectOriginAndGateClaims,
} from '#/execution/target-claims.service.ts'
import { loadRun } from '#/execution/authority.service.ts'
import {
  FIFTH_EFFECTS_BUILD,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'

useSystemClock()

interface Ids {
  target: string
  context: string
}

/** A second target, since the seeded one already owns its listener. */
async function addTarget(pool: Pool): Promise<Ids> {
  const ids = { target: randomUUID(), context: randomUUID() }
  // The target and its current context reference each other; the check waits for COMMIT.
  await transaction(pool, async (client) => {
    await client.query('INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)', [
      ids.target,
      ids.context,
      'owned-disposable',
    ])
    await client.query('INSERT INTO target_context VALUES ($1,$2,1,$3)', [
      ids.context,
      ids.target,
      Buffer.alloc(32),
    ])
  })
  return ids
}

const FIFTH = { build: FIFTH_EFFECTS_BUILD, capability: 'owned-fake-effects/5' }
const STAGE = { build: STAGE_EFFECTS_BUILD, capability: STAGE_EFFECTS_CAPABILITY }

function addDeployment(db: Pool | PoolClient, ids: Ids, origin: string, version = FIFTH) {
  return db.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
    randomUUID(),
    randomUUID(),
    ids.target,
    ids.context,
    origin,
    'other',
    version.build,
    version.capability,
  ])
}

describe('target-claims.repository', () => {
  test('the apply login binds its gate, and the other logins may only read it', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { fixture } = f
    const { runId } = await f.reserve()
    const { plan } = await loadRun(fixture.apply.pool, runId)
    const gate = new ExternalGate(fixture.gateRoot)

    // A gate the writer rejects never becomes the location, so the right one still can.
    const stray = join(fixture.gateRoot, 'witnesses', 'stray.txt')
    await writeFile(stray, 'not a witness', { mode: 0o600 })
    await expect(gate.check(fixture.apply.pool, plan)).rejects.toThrow('external_witness_corrupt')
    assert.isNull(await boundClaimRoot(fixture.apply.pool, plan.targetId))
    await rm(stray)

    await gate.check(fixture.apply.pool, plan)

    for (const pool of [fixture.apply.pool, fixture.runner.pool, fixture.api.pool]) {
      assert.strictEqual(await boundClaimRoot(pool, plan.targetId), fixture.gateRoot)
    }
    for (const pool of [fixture.runner.pool, fixture.api.pool]) {
      await expect(
        transaction(pool, (client) =>
          insertDesignatedTargetClaim(client, { targetId: plan.targetId }, '/elsewhere'),
        ),
      ).rejects.toMatchObject({ code: '42501' })
    }
  })

  test('an origin and a gate each serve one target, whatever build or spelling names them', async (t) => {
    const db = await isolatedDatabase()
    testCleanup(t).after(() => db.dispose())
    const [owner, other] = [await addTarget(db.pool), await addTarget(db.pool)]
    const origin = 'http://127.0.0.1:4310'
    await addDeployment(db.pool, owner, origin)
    await transaction(db.pool, (client) =>
      insertDesignatedTargetClaim(client, { targetId: owner.target }, '/gate'),
    )

    for (const version of [FIFTH, STAGE]) {
      await expect(addDeployment(db.pool, other, origin, version)).rejects.toThrow(
        'deployment_origin_bound_to_another_target',
      )
    }
    const claims = async (targetId: string, named: string, gate: string) =>
      (await selectOriginAndGateClaims(db.pool, { origin: named, targetId }, gate)).rows[0]
    assert.deepEqual(await claims(other.target, 'http://[::1]:4310', '/gate'), {
      origin_in_use: true,
      gate_in_use: true,
    })
    assert.deepEqual(await claims(owner.target, origin, '/gate'), {
      origin_in_use: false,
      gate_in_use: false,
    })
    // A runner's URL origin spells port 80 with no port, so `:80` is not canonical.
    for (const spelling of [
      'http://[::1]:4311',
      'http://localhost:4311',
      'http://127.0.0.1:80',
      'http://127.0.0.1:70000',
    ]) {
      await expect(addDeployment(db.pool, other, spelling), spelling).rejects.toThrow(
        'deployment_origin_not_canonical',
      )
    }
    await addDeployment(db.pool, other, 'http://127.0.0.1')
  })

  test('an origin stays with one target when two take it at once', async (t) => {
    const db = await isolatedDatabase()
    const [first, second] = [await addTarget(db.pool), await addTarget(db.pool)]
    const later = await db.pool.connect()
    testCleanup(t).after(async () => {
      later.release()
      await db.dispose()
    })
    const origin = 'http://127.0.0.1:9'
    // The later transaction's snapshot predates the first insert's commit.
    await later.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    await later.query('SELECT 1 FROM executor_deployment LIMIT 1')
    await addDeployment(db.pool, first, origin)

    await expect(addDeployment(later, second, origin)).rejects.toThrow()

    await later.query('ROLLBACK')
    const owners = await db.pool.query(
      'SELECT target_id FROM executor_deployment WHERE origin=$1',
      [origin],
    )
    assert.deepEqual(owners.rows, [{ target_id: first.target }])
  })
})
