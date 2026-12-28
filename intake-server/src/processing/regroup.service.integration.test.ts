import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('regroup.service', () => {
  test('an operator move supersedes queued successors, and a stale pin settles at claim', async (t) => {
    const { fixture, deps, batchId, read, lot, successors, identities } = await formedBatch(t)
    const led = await lot('led 0603 red')
    const crystal = await lot('16 mhz crystal')
    const crystalBefore = await successors(crystal.id)
    const snapshot = await read()
    const observation = snapshot.evidence_observations!.find((item) => item.lot_id === led.id)!
    const moved = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: snapshot.revision,
      change: { kind: 'observation_move', observation_id: observation.id, lot_id: crystal.id },
    })
    assert.strictEqual(moved.status, 200)
    // Both lots' observation sets changed: their queued successors wait for a new identity. The
    // LED identity cited the moved observation, so it is stale for that reason.
    for (const [lotId, reason] of [
      [led.id, 'evidence_removed'],
      [crystal.id, 'lot_regrouped'],
    ]) {
      assert.deepEqual(
        (await successors(lotId)).map((row) => [row.job_state, row.attempt_state]),
        [
          ['superseded', 'superseded'],
          ['superseded', 'superseded'],
        ],
      )
      assert.deepEqual(
        (await identities(lotId)).map((row) => row.stale),
        [reason],
      )
    }
    // A worker that picks up a superseded successor settles it without running.
    assert.strictEqual(
      await runSessionTurn(deps, crystalBefore[0].attempt_id, new AbortController().signal),
      'cancelled',
    )
    const session = await fixture.db.pool.query<{ session_state: string }>(
      'SELECT session_state FROM agent_session WHERE attempt_id=$1',
      [crystalBefore[0].attempt_id],
    )
    assert.strictEqual(session.rows[0].session_state, 'cancelled')
  })
})
