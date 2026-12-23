import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import { selectDispatchableCommands } from './attempt-state.repository.ts'

useSystemClock()

describe('attempt-state repository', () => {
  test('a lot group’s one command takes one place in a dispatch pass, however many lots share it', async (t) => {
    const { fixture, batchId } = await formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      note: '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel',
      lotsPerSession: { research: 5, images: 5 },
    })
    const queued = await fixture.db.pool.query<{ command_id: string; lots: number }>(
      `SELECT a.command_id, count(*)::int AS lots
       FROM processing_attempt a JOIN processing_job j ON j.current_attempt_id=a.id
       JOIN command c ON c.id=a.command_id
       WHERE a.batch_id=$1 AND a.state='queued' GROUP BY 1,c.created_at,c.id ORDER BY c.created_at,c.id`,
      [batchId],
    )
    assert.deepEqual(
      queued.rows.map((row) => row.lots),
      [3, 3],
    )

    const { actorId, targetId, targetContextId } = fixture.config
    const pass = await transaction(fixture.runner.pool, (client) =>
      selectDispatchableCommands(
        client,
        actorId,
        targetId,
        targetContextId,
        sessionHandlerVersion,
        2,
      ),
    )

    assert.deepEqual(
      pass.map((row) => row.commandId),
      queued.rows.map((row) => row.command_id),
    )
  })
})
