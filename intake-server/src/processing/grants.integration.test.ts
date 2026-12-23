import { useSystemClock } from '#test/support/clocks.ts'
import { describe, expect, test } from 'vitest'
import type { Pool } from 'pg'
import { processingFixture } from '#test/support/processing.ts'
import { grantAgentWriter, grantProcessing } from './grants.ts'

useSystemClock()

describe('processing grants', () => {
  test('refreshed grants leave the actor lane to the API role, whatever an earlier build granted', async () => {
    const fixture = await processingFixture({ autoStart: false })
    const admin = fixture.db.pool
    const { api, runner, writer } = fixture
    const readLane = (pool: Pool) => pool.query('SELECT actor_id FROM processing_lane FOR UPDATE')
    try {
      for (const { name } of [runner, writer]) {
        await admin.query(`GRANT SELECT, INSERT, UPDATE(actor_id) ON processing_lane TO ${name}`)
      }
      await readLane(runner.pool)
      await readLane(writer.pool)

      await grantProcessing(admin, api.name)
      await grantProcessing(admin, runner.name, 'runner')
      await grantAgentWriter(admin, writer.name)

      await readLane(api.pool)
      for (const { pool } of [runner, writer]) {
        await expect(readLane(pool)).rejects.toMatchObject({ code: '42501' })
        await expect(pool.query('SELECT actor_id FROM processing_lane')).rejects.toMatchObject({
          code: '42501',
        })
      }
    } finally {
      await fixture.dispose()
    }
  })
})
