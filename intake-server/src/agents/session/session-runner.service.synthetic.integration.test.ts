import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { runSessionTurn } from './session-runner.service.ts'
import { stageJob } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('the synthetic stage drivers', () => {
  test('the synthetic /7 drivers hand over, release and cite the photo, and publish typed outputs', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, images: true })
    const { fixture, deps, batchId } = batch
    const kinds = async (attemptId: string) =>
      (
        await fixture.db.pool.query<{ kind: string; sources: { kind: string }[] }>(
          `SELECT convert_from(value_bytes,'UTF8')::jsonb->>'schema_version' AS kind,
           convert_from(value_bytes,'UTF8')::jsonb->'sources' AS sources
         FROM processing_proposal WHERE attempt_id=$1`,
          [attemptId],
        )
      ).rows
    const lead = await kinds(batch.leadAttempt)
    // An identity for each lot, and facts for the LED lot, the one with a printed count.
    assert.deepEqual(lead.map((row) => row.kind).sort(), [
      'examine-facts/1',
      'examine-identity/2',
      'examine-identity/2',
    ])
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    assert.strictEqual(
      await runSessionTurn(deps, research.attemptId, new AbortController().signal),
      'waiting_input',
    )
    const [published] = await kinds(research.attemptId)
    assert.strictEqual(published.kind, 'research/1')
    assert.deepEqual(
      published.sources.map((item) => item.kind),
      ['note', 'media_version'],
    )
    const released = await fixture.db.pool.query(
      "SELECT 1 FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_release'",
      [research.attemptId],
    )
    assert.ok(released.rowCount)
    // The history shows the proposal and the photo view, not the release.
    const history = (await fixture.http(`/batches/${batchId}/processing/${research.jobId}/history`))
      .value as { entries: { details: { kind: string } }[] }
    const shown = history.entries.map((entry) => entry.details.kind)
    assert.ok(shown.includes('proposal') && shown.includes('photo_view'))
    assert.ok(!shown.includes('photo_release'))

    // Without the decoder Images publishes no recipes, and its repeated quantity question returns
    // Research's.
    assert.strictEqual(
      await runSessionTurn(deps, images.attemptId, new AbortController().signal),
      'finished',
    )
    assert.deepEqual(await kinds(images.attemptId), [])
    const questions = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_question WHERE batch_id=$1',
      [batchId],
    )
    assert.deepEqual(
      questions.rows.map((row) => row.job_id),
      [research.jobId],
    )
  })
})
