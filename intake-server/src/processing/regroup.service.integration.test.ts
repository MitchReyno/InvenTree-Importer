import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch, photoWithNote } from '#test/support/lot-pipeline.ts'
import { runSessionTurn, queueSessionResume } from '#/agents/session/session-runner.service.ts'
import { transaction } from '#/db/database.ts'
import { triggerExamine } from './examine-trigger.service.ts'
import { decodeSessionInput } from './session-input.ts'
import { successorOf } from '#test/support/stage-briefs.ts'

useSystemClock()

describe('successors of a lot an operator moves', () => {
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

  describe('regrouping an earlier batch', () => {
    test('a legacy regroup supersedes a successor queued for a resume, and its replacement stays /6', async (t) => {
      const batch = await formedBatch(t)
      const { fixture, deps, batchId, leadJob, leadAttempt } = batch
      fixture.config.syntheticRoute = 'local'
      const { lot: led, row: research } = await successorOf(batch, 'led 0603 red', 'research')
      assert.strictEqual(
        await runSessionTurn(deps, research.attempt_id, new AbortController().signal),
        'waiting_input',
      )
      await fixture.db.pool.query(
        `INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key)
     SELECT gen_random_uuid(),$1,COALESCE(max(seq),0)+1,'revision',$2::jsonb,'test-revision'
     FROM agent_session_inbox WHERE session_lineage_id=$1`,
        [research.job_id, JSON.stringify({ fields: ['identity'], reason: 'Revised.' })],
      )
      await transaction(fixture.runner.pool, (client) =>
        queueSessionResume(client, research.job_id),
      )
      // A later photo of the same reel joins the lot: the lead regroups it and republishes.
      await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
      await triggerExamine(fixture.writer.pool, fixture.config, {
        quietMs: 0,
      })
      await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
      assert.strictEqual(
        await runSessionTurn(deps, leadAttempt, new AbortController().signal),
        'finished',
      )
      const prior = await fixture.db.pool.query<{ state: string }>(
        'SELECT state FROM processing_attempt WHERE id=$1',
        [research.attempt_id],
      )
      assert.strictEqual(prior.rows[0].state, 'superseded')
      const replaced = (await batch.successors(led.id)).find((row) => row.stage === 'research')!
      assert.notStrictEqual(replaced.attempt_id, research.attempt_id)
      assert.strictEqual(
        decodeSessionInput(replaced.input_bytes, replaced.input_digest).schema_version,
        'bench-intake-input/6',
      )
    })
  })
})
