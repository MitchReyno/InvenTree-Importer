import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { edit, snapshotOf } from '#test/support/batch-routes.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import { transaction } from '#/db/database.ts'
import { queueSessionResume, runSessionTurn } from './session-runner.service.ts'
import { stageJob } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('the synthetic stage drivers', () => {
  test('the synthetic /7 drivers hand over, release and cite the photo, and publish typed outputs', async (t) => {
    const batch = await formedBatch(t, { images: true })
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
  test('a Research session keeps its output, patched, once the lot is identified again', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, deps, batchId } = batch
    const name = { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' }
    await publishIdentity(batch, await ledLot(batch), name)
    await settleClear(fixture)
    const { attemptId, jobId, lot } = await stageJob(batch, 'led 0603 red', 'research')
    const turn = () => runSessionTurn(deps, attemptId, new AbortController().signal)
    const outputs = async () =>
      (
        await fixture.db.pool.query<{ id: string; value: Record<string, unknown> }>(
          `SELECT p.id, convert_from(p.value_bytes,'UTF8')::jsonb AS value
           FROM processing_proposal p JOIN processing_message m ON m.id=p.message_id
           WHERE processing_proposal_job(p.id)=$1 ORDER BY m.sequence`,
          [jobId],
        )
      ).rows
    assert.strictEqual(await turn(), 'waiting_input')
    const [earlier] = await outputs()

    const { evidence_observations } = await snapshotOf(fixture, batchId)
    const reading = evidence_observations.find(({ id }) => id === lot.evidence_observation_ids[0])!
    assert.ok(reading.region.kind === 'pixels')
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: reading.id,
      evidence_version_id: reading.evidence_version_id,
      page: reading.page,
      region: { ...reading.region, width: reading.region.width - 1 },
    })
    // The scripted lead leaves a reading the operator corrected, so its new identity is given here.
    await publishIdentity(batch, await ledLot(batch), { ...name, mpn: 'LTST-C191KGKT' })
    await settleClear(fixture)
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, jobId))
    await turn()

    const [, now, ...more] = await outputs()
    assert.isEmpty(more)
    assert.notStrictEqual(now.value.summary, earlier.value.summary)
    assert.deepEqual(
      { ...now.value, summary: null, relies_on: null },
      { ...earlier.value, summary: null, relies_on: null },
    )
    const kept = await fixture.db.pool.query<{ kept_from: string }>(
      'SELECT kept_from FROM processing_proposal_kept WHERE proposal_id=$1',
      [now.id],
    )
    assert.deepEqual(kept.rows, [{ kept_from: earlier.id }])
  })
})
