import { assert, describe, test, type TestContext } from 'vitest'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { researcher, staleReason, toldNow, valueItems } from '#test/support/relied-values.ts'
import { result, revisions, tools } from '#test/support/stage-outputs.ts'
import { inputOf, running } from '#test/support/stage-sessions.ts'
import { publishFacts } from '#test/support/value-notices.ts'

useSystemClock()

/** A lot the lead counted at 500, with an output of Research's that names that. */
async function counted(t: TestContext) {
  const batch = await formedBatch(t)
  const { fixture, batchId } = batch
  const led = await ledLot(batch)
  await publishFacts(batch, led, { quantity: '500' })
  const research = await researcher(batch)

  /** A session asks how many are left and how they are packed, and the operator says a reel. */
  const answer = async (attemptId: string, left: string) => {
    const asked = await result(
      tools(batch).ask(await running(fixture, attemptId), syntheticQuestion(led.lot.id)),
    )
    assert.isTrue(asked.ok, JSON.stringify(asked))
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: attemptId,
      input_sha256: (await inputOf(fixture, attemptId)).digest,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: left, basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
  }

  /** The kinds of change in each revision a session was sent, and the steps of its answers. */
  const told = async (lineageId: string) =>
    (await revisions(fixture, lineageId)).map(({ changes = [] }) => ({
      kinds: changes.map(({ kind }) => kind),
      steps: changes.flatMap((change) =>
        change.kind === 'answer' ? change.steps.map(({ step_id }) => step_id) : [],
      ),
    }))

  /** The steps of each answer to its own question a session was given. */
  const answers = async (lineageId: string) => {
    const { rows } = await fixture.db.pool.query<{ steps: { step_id: string }[] }>(
      `SELECT payload->'steps' AS steps FROM agent_session_inbox
       WHERE session_lineage_id=$1 AND kind='answer' ORDER BY seq`,
      [lineageId],
    )
    return rows.map(({ steps }) => steps.map(({ step_id }) => step_id))
  }

  return { batch, research, answer, told, answers }
}

describe('an answer that gives the quantity an output named', () => {
  test('stales the asker’s output, and the asker gets the answer alone', async (t) => {
    const { batch, research, answer, told, answers } = await counted(t)
    const output = await research.publish([research.relied('quantity', '500')])

    await answer(research.attemptId, '480')

    assert.strictEqual(await staleReason(batch, output), 'answer_received')
    assert.deepEqual(await answers(research.jobId), [['left', 'packing']])
    assert.deepEqual(await told(research.jobId), [])
  })

  test('reaches Research with every step beside the new value, once', async (t) => {
    const { batch, research, answer, told } = await counted(t)
    const output = await research.publish([research.relied('quantity', '500')])

    await answer(batch.leadAttempt, '480')

    assert.strictEqual(await staleReason(batch, output), 'answer_received')
    assert.deepEqual((await valueItems(batch, research.jobId)).map(toldNow), [['quantity: 480']])
    assert.deepEqual(await told(research.jobId), [
      { kinds: ['answer', 'value', 'proposal'], steps: ['left', 'packing'] },
    ])
    // Its own count was replaced, but it isn't sent the answer again.
    assert.deepEqual(await told(batch.leadJob), [{ kinds: ['override'], steps: [] }])
  })

  test('is sent once to a session with another output that names only the packaging', async (t) => {
    const { batch, research, answer, told } = await counted(t)
    const counts = await research.publish([research.relied('quantity', '500')])
    const packs = await research.publish([research.relied('packaging', null)])

    await answer(batch.leadAttempt, '480')

    assert.strictEqual(await staleReason(batch, counts), 'answer_received')
    assert.strictEqual(await staleReason(batch, packs), 'answer_received')
    assert.deepEqual(await told(research.jobId), [
      { kinds: ['answer', 'value', 'proposal'], steps: ['left', 'packing'] },
      { kinds: ['field', 'proposal'], steps: [] },
    ])
  })

  test('reaches Research with every step when it confirms the number, its output still current', async (t) => {
    const { batch, research, answer, told } = await counted(t)
    // One relies on the quantity by its fields too, the other only by the value it names.
    const outputs = [
      await research.publish([research.relied('quantity', '500')]),
      await research.publish([research.relied('quantity', '500')], ['identity']),
    ]

    await answer(batch.leadAttempt, '500')

    for (const output of outputs) {
      assert.isNull(await staleReason(batch, output))
    }
    const [item, ...more] = await told(research.jobId)
    assert.deepEqual(more, [])
    assert.deepEqual(item.steps, ['left', 'packing'])
    assert.notInclude(item.kinds, 'proposal')
    assert.deepEqual(await told(batch.leadJob), [])
  })
})
