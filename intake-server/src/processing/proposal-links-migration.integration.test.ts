import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { migrate } from '#/operations/migrate.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase, migrateBefore, seedAuthority } from '#test/support/database.ts'
import { seedJobRows } from '#test/support/job-rows.ts'

useSystemClock()

describe('proposal-links-migration', () => {
  const MIGRATION = '0112_proposal_links.sql'
  const job = {
    stage: 'research',
    profileId: 'synthetic-session/1',
    manifest: { schema_version: 'bench-intake-input/7' },
  }

  async function earlierDatabase(t: TestContext) {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await migrateBefore(db.pool, MIGRATION)
    return { pool: db.pool, identity: await seedAuthority(db.pool) }
  }

  test('a proposal published without links refuses the migration and is kept', async (t) => {
    const earlier = await earlierDatabase(t)
    await seedJobRows(earlier, { ...job, proposal: { schema_version: 'research/1' } })

    await expect(migrate(earlier.pool)).rejects.toMatchObject({
      code: '23514',
      message: expect.stringContaining('pnpm dev:wipe-batches'),
    })
    const kept = await earlier.pool.query('SELECT 1 FROM processing_proposal')
    assert.strictEqual(kept.rowCount, 1)
    const applied = await earlier.pool.query('SELECT 1 FROM schema_migration WHERE name=$1', [
      MIGRATION,
    ])
    assert.strictEqual(applied.rowCount, 0)
  })

  test('a batch with no proposal yet carries on', async (t) => {
    const earlier = await earlierDatabase(t)
    await seedJobRows(earlier, job)

    await migrate(earlier.pool)

    const links = await earlier.pool.query('SELECT 1 FROM processing_proposal_link')
    assert.strictEqual(links.rowCount, 0)
    assert.strictEqual((await earlier.pool.query('SELECT 1 FROM processing_job')).rowCount, 1)
  })
})
