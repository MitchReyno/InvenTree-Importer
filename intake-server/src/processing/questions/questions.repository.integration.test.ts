import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { transaction } from '#/db/database.ts'
import {
  selectBlockingQuestions,
  updateQuestionBlocking,
  updateQuestionState,
} from './questions.repository.ts'

useSystemClock()

describe('stored questions', () => {
  test('only an open question takes the blocking mark, once, and is listed while open', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const lot = await batch.lot('led 0603 red')
    const lead = await running(fixture, batch.leadAttempt)
    const asked = await result(tools(batch).ask(lead, syntheticQuestion(lot.id)))
    assert.ok(asked.id, JSON.stringify(asked))
    const id = asked.id
    const mark = () =>
      transaction(fixture.runner.pool, (client) => updateQuestionBlocking(client, id, true))
    const blocking = async () =>
      (await transaction(fixture.api.pool, (client) => selectBlockingQuestions(client, batchId)))
        .rows

    assert.isEmpty(await blocking())
    assert.strictEqual((await mark()).rowCount, 1)
    assert.strictEqual((await mark()).rowCount, 0)
    assert.deepEqual(await blocking(), [
      { job_id: batch.leadJob, attempt_id: batch.leadAttempt, lot_id: lot.id },
    ])
    const stored = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_question WHERE id=$1',
      [id],
    )
    assert.strictEqual(stored.rows[0].revision, '1')

    await transaction(fixture.runner.pool, (client) =>
      updateQuestionState(client, 'superseded', id),
    )
    assert.isEmpty(await blocking())
    assert.strictEqual((await mark()).rowCount, 0)
  })
})
