import { randomUUID } from 'node:crypto'
import { testCleanup } from '@invimport/test-kit'
import type { Pool } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { grantCapture } from '#/capture/grants.ts'
import { transaction } from '#/db/database.ts'
import { approvedStock } from '#/execution/stock-outcome.service.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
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

  test('a role writes a proposal’s links exactly when it can publish one, and none changes them', async () => {
    const fixture = await processingFixture({ autoStart: false })
    const { pool } = fixture.db
    const outsider = `intake_${randomUUID().replaceAll('-', '')}`
    await pool.query(`CREATE ROLE ${outsider}`)
    try {
      const { rows } = await pool.query<{ role: string } & Record<string, boolean>>(
        `SELECT role,
           has_table_privilege(role,'processing_proposal','INSERT') AS publishes,
           has_table_privilege(role,'processing_proposal_link','INSERT') AS links,
           has_table_privilege(role,'processing_proposal','SELECT') AS reads,
           has_table_privilege(role,'processing_proposal_link','SELECT') AS reads_links,
           has_table_privilege(role,'processing_proposal_link','UPDATE,DELETE,TRUNCATE') AS changes
         FROM unnest($1::text[]) role`,
        [[fixture.api.name, fixture.runner.name, fixture.writer.name, outsider]],
      )
      for (const row of rows) {
        assert.strictEqual(row.links, row.publishes, row.role)
        assert.strictEqual(row.reads_links, row.reads, row.role)
        assert.isFalse(row.changes, row.role)
      }
      const publishers = rows.filter((row) => row.publishes).map((row) => row.role)
      assert.include(publishers, fixture.writer.name)
      assert.notInclude(publishers, outsider)
    } finally {
      await pool.query(`DROP ROLE ${outsider}`)
      await fixture.dispose()
    }
  })

  test('the API role reads what became of an approved lot, without the grants that approve one', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { pool } = f.fixture.db
    const role = `intake_${randomUUID().replaceAll('-', '')}`
    await pool.query(`CREATE ROLE ${role} NOSUPERUSER NOCREATEDB NOCREATEROLE`)
    try {
      await grantFoundation(pool, role)
      await grantCapture(pool, role)
      await grantProcessing(pool, role)
      const { runId } = await f.reserve()
      const key = f.capture.a.id
      const found = () =>
        transaction(pool, async (client) => {
          await client.query(`SET LOCAL ROLE ${role}`)
          return approvedStock(client, runId)
        })

      await f.fixture.fake.fault('drop_response')
      await f.apply(runId)
      await f.fixture.fake.fault('none')
      assert.deepEqual(await found(), [{ operationKey: key, certainty: 'unknown', remotePk: null }])

      const [made] = await f.fixture.fake.items()
      await answerEffect(f, runId, key, { kind: 'name_record', remotePk: made!.pk })
      assert.deepEqual(await found(), [
        { operationKey: key, certainty: 'confirmed', remotePk: made!.pk },
      ])
    } finally {
      await pool.query(`DROP OWNED BY ${role}`)
      await pool.query(`DROP ROLE ${role}`)
    }
  })
})
