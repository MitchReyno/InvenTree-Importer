import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { notifyRevision } from '#/processing/currentness.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { ageNotices } from '#test/support/value-notices.ts'
import { selectPendingGroups, selectPendingLineages } from './session-reads.repository.ts'

useSystemClock()

describe('session-reads.repository', () => {
  test('the sweep reads an idle session with a settled notice, in its own running batch', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { pool } = batch.fixture.db
    const { config } = batch.fixture
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
    // Everything sent while the batch formed is read, so only the notices below are pending.
    await pool.query(
      `INSERT INTO agent_session_cursor(session_lineage_id,acked_seq)
       SELECT session_lineage_id, max(seq) FROM agent_session_inbox GROUP BY session_lineage_id
       ON CONFLICT (session_lineage_id) DO UPDATE SET acked_seq=excluded.acked_seq`,
    )
    await pool.query("UPDATE agent_session SET session_state='finished' WHERE attempt_id=ANY($1)", [
      [batch.leadAttempt, research.attempt_id],
    ])
    const read = async (scope = config) => {
      const { runner } = batch.fixture
      const lineages = await selectPendingLineages(runner.pool, scope, 20)
      const groups = await selectPendingGroups(
        runner.pool,
        scope.actorId,
        scope.targetId,
        scope.targetContextId,
      )
      return {
        lineages: lineages.map((row) => row.lineageId),
        groups: groups.rows.map((row) => row.attempt_id),
      }
    }
    const none = { lineages: [], groups: [] }
    assert.deepEqual(await read(), none)

    for (const lineage of [batch.leadJob, research.job_id]) {
      await transaction(batch.fixture.api.pool, (client) =>
        notifyRevision(
          client,
          lineage,
          `value:${randomUUID()}:1:${lineage}`,
          {
            fields: ['quantity'],
            reason: 'A value changed.',
            changes: [
              { kind: 'value', lot_id: lot.id, field: 'quantity', to: '480', ref: 'a'.repeat(64) },
            ],
          },
          { origin: { by: 'operator' }, briefRevision: '1' },
        ),
      )
    }
    assert.deepEqual(await read(), none)

    await ageNotices(batch, batch.leadJob, 61)
    assert.deepEqual(await read(), { lineages: [batch.leadJob], groups: [] })
    await ageNotices(batch, research.job_id, 61)
    const both = { lineages: [batch.leadJob], groups: [research.attempt_id] }
    assert.deepEqual(await read(), both)
    assert.deepEqual(await read({ ...config, actorId: randomUUID() }), none)

    await pool.query('UPDATE capture_batch SET archived=true WHERE id=$1', [batch.batchId])
    assert.deepEqual(await read(), none)
  })
})
