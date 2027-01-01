import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { Pool } from 'pg'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'
import { seedJobRows } from '#test/support/job-rows.ts'

useSystemClock()

describe('dead-state-migration', () => {
  const MIGRATION = '0088_drop_dead_state.sql'
  /** The one after it: these cases stop there, so later migrations don't read their rows. */
  const NEXT = '0089_own_record_missing_conflict.sql'
  const manifest = { fixture: 'dead-state-migration' }
  const RETIRED = [
    'native-agent/1',
    'restricted-research-stub/1',
    'shared-vm-agent/2',
    'shared-vm-agent/3',
    'synthetic-research/1',
    'synthetic-research/2',
  ]
  const KEPT = [
    'native-agent/2',
    'native-agent/3',
    'shared-vm-agent/1',
    'shared-vm-agent/4',
    'synthetic-session/1',
  ]

  /** A database as deployed before the migration, with an actor and a drain fence. */
  async function earlierDatabase(t: TestContext) {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, MIGRATION)
    const identity = await seedAuthority(db.pool)
    await db.pool.query("INSERT INTO agent_vm_drain_fence(actor_id,set_by) VALUES($1,'api')", [
      identity.actor,
    ])
    await db.pool.query('INSERT INTO processing_lane(actor_id) VALUES($1)', [identity.actor])
    return { pool: db.pool, identity }
  }

  async function profiles(pool: Pool) {
    const rows = await pool.query<{ id: string }>('SELECT id FROM processing_profile')
    return rows.rows.map((row) => row.id).sort()
  }

  async function applied(pool: Pool) {
    const rows = await pool.query('SELECT 1 FROM schema_migration WHERE name=$1', [MIGRATION])
    return rows.rowCount === 1
  }

  test('the dead tables, function, lane column and retired profiles go; current rows stay', async (t) => {
    const earlier = await earlierDatabase(t)
    const { pool, identity } = earlier
    assert.deepEqual(await profiles(pool), [...RETIRED, ...KEPT].sort())
    await seedJobRows(earlier, { stage: 'research', profileId: 'synthetic-session/1', manifest })
    const packs = 'SELECT count(*)::int AS n FROM processing_stage_instructions'
    const packsBefore = await pool.query(packs)

    await migrateBefore(pool, NEXT)

    const gone = await pool.query<{ name: string; relation: string | null }>(
      `SELECT name, to_regclass('public.'||name)::text AS relation FROM unnest($1::text[]) AS name`,
      [
        [
          'processing_dependency',
          'research_receipt',
          'agent_vm_drain_fence',
          'agent_session_parked',
          'agent_session_drain_turn',
        ],
      ],
    )
    assert.deepEqual(
      gone.rows.filter((row) => row.relation !== null),
      [],
    )
    const order = await pool.query(
      "SELECT to_regproc('public.require_processing_dependency_order') AS name",
    )
    assert.isNull(order.rows[0].name)
    const lane = await pool.query('SELECT * FROM processing_lane')
    assert.deepEqual(lane.rows, [{ actor_id: identity.actor }])
    assert.deepEqual(await profiles(pool), KEPT)
    assert.deepEqual((await pool.query(packs)).rows, packsBefore.rows)
    assert.strictEqual((await pool.query('SELECT 1 FROM processing_attempt')).rowCount, 1)
  })

  test('the narrowed checks refuse a removed stage and a retired profile, and profiles stay immutable', async (t) => {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, NEXT)
    const identity = await seedAuthority(db.pool)
    const seeded = { pool: db.pool, identity }
    for (const stage of ['reading', 'identifying']) {
      await expect(
        seedJobRows(seeded, { stage, profileId: 'synthetic-session/1', manifest }),
      ).rejects.toMatchObject({ code: '23514', constraint: 'processing_job_stage_check' })
    }
    await seedJobRows(seeded, { stage: 'images', profileId: 'synthetic-session/1', manifest })
    await expect(
      db.pool.query(
        "INSERT INTO processing_profile VALUES('shared-vm-agent/3','native_unverified','processing/5','\\x00',decode(repeat('00',32),'hex'),'native-session-web-tools/1')",
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'processing_profile_version_pair_check',
    })
    await expect(
      db.pool.query("DELETE FROM processing_profile WHERE id='shared-vm-agent/4'"),
    ).rejects.toMatchObject({ code: '23000', message: 'immutable_authority' })
  })

  for (const [label, job, refusal] of [
    [
      'an attempt bound to a retired profile',
      { stage: 'research', profileId: 'shared-vm-agent/3' },
      { code: '23503' },
    ],
    [
      'a job at a removed stage',
      { stage: 'reading', profileId: 'synthetic-session/1' },
      { code: '23514', constraint: 'processing_job_stage_check' },
    ],
  ] as const) {
    test(`${label} refuses the whole migration and loses nothing`, async (t) => {
      const earlier = await earlierDatabase(t)
      await seedJobRows(earlier, { ...job, manifest })

      await expect(migrateBefore(earlier.pool, NEXT)).rejects.toMatchObject(refusal)

      assert.isFalse(await applied(earlier.pool))
      assert.deepEqual(await profiles(earlier.pool), [...RETIRED, ...KEPT].sort())
      const fence = await earlier.pool.query('SELECT 1 FROM agent_vm_drain_fence')
      assert.strictEqual(fence.rowCount, 1)
    })
  }
})
