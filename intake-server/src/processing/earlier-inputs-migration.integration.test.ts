import { testCleanup } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import type { Pool } from 'pg'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { migrate } from '#/operations/migrate.service.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'
import { seedJobRows } from '#test/support/job-rows.ts'

useSystemClock()

describe('earlier-inputs-migration', () => {
  const MIGRATION = '0111_drop_earlier_inputs.sql'
  /** The one after it, which refuses the proposal the first case keeps. */
  const NEXT = '0112_proposal_links.sql'
  const RETIRED = ['native-agent/2', 'shared-vm-agent/1']
  const KEPT = ['native-agent/3', 'shared-vm-agent/4', 'synthetic-session/1']
  const CURRENT = { schema_version: 'bench-intake-input/7' }
  const current = { stage: 'research', profileId: 'synthetic-session/1', manifest: CURRENT }

  async function earlierDatabase(t: TestContext) {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, MIGRATION)
    return { pool: db.pool, identity: await seedAuthority(db.pool) }
  }

  async function profiles(pool: Pool) {
    const rows = await pool.query<{ id: string }>('SELECT id FROM processing_profile')
    return rows.rows.map((row) => row.id).sort()
  }

  test('current rows stay, the retired profiles go, and an Inventory job is refused after', async (t) => {
    const earlier = await earlierDatabase(t)
    assert.deepEqual(await profiles(earlier.pool), [...RETIRED, ...KEPT].sort())
    await seedJobRows(earlier, { ...current, proposal: { schema_version: 'research/1' } })

    await migrateBefore(earlier.pool, NEXT)

    assert.deepEqual(await profiles(earlier.pool), KEPT)
    const kept = await earlier.pool.query('SELECT 1 FROM processing_proposal')
    assert.strictEqual(kept.rowCount, 1)
    await expect(seedJobRows(earlier, { ...current, stage: 'inventory' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'processing_job_stage_check',
    })
    await expect(
      earlier.pool.query("DELETE FROM processing_profile WHERE id='shared-vm-agent/4'"),
    ).rejects.toMatchObject({ code: '23000', message: 'immutable_authority' })
  })

  const wipe = { code: '23514', message: expect.stringContaining('pnpm dev:wipe-batches') }
  for (const [label, job, refusal] of [
    [
      'an input of an earlier version',
      { ...current, manifest: { schema_version: 'bench-intake-input/6' } },
      wipe,
    ],
    ['an input naming no version', { ...current, manifest: { stage: 'research' } }, wipe],
    [
      'a proposal of an earlier version',
      { ...current, proposal: { schema_version: 'bench-intake-proposal/6' } },
      wipe,
    ],
    ['a proposal naming no version', { ...current, proposal: { summary: 'A resistor' } }, wipe],
    [
      'an Inventory job',
      { ...current, stage: 'inventory' },
      { code: '23514', constraint: 'processing_job_stage_check' },
    ],
    [
      'an attempt bound to a retired profile',
      { ...current, profileId: 'shared-vm-agent/1' },
      { code: '23503' },
    ],
  ] as const) {
    test(`${label} refuses the whole migration and loses nothing`, async (t) => {
      const earlier = await earlierDatabase(t)
      await seedJobRows(earlier, job)

      await expect(migrate(earlier.pool)).rejects.toMatchObject(refusal)

      const applied = await earlier.pool.query('SELECT 1 FROM schema_migration WHERE name=$1', [
        MIGRATION,
      ])
      assert.strictEqual(applied.rowCount, 0)
      assert.deepEqual(await profiles(earlier.pool), [...RETIRED, ...KEPT].sort())
      const jobs = await earlier.pool.query('SELECT 1 FROM processing_job')
      assert.strictEqual(jobs.rowCount, 1)
    })
  }
})
