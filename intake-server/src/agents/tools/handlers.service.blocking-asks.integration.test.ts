import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import type { Batch } from '#test/support/field-figures.ts'
import { sessionIssues, splitLot } from '#test/support/lot-flags.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { requeueLot, running } from '#test/support/stage-sessions.ts'
import { edit, inputOf, result, snapshotOf, stageJob, tools } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('questions that block approval', () => {
  /** A question about the lot's research, which no field question covers. */
  const question = (subjectId: string | null, more: object = {}) => ({
    schema_version: 'bench-intake-question/2',
    subject_id: subjectId,
    reason: 'The reel looks opened.',
    fields: ['research'],
    title: 'Is it unused?',
    steps: [
      { id: 'state', prompt: 'Is it unused?', assumption: 'Unused.', answer: { kind: 'text' } },
    ],
    ...more,
  })

  async function asked(batch: Batch, token: string, ask: object) {
    const output = await result(tools(batch).ask(token, ask))
    assert.ok(output.ok, JSON.stringify(output))
    return output
  }

  async function shown(batch: Batch, questionId: string) {
    const read = await batch.fixture.http(`/batches/${batch.batchId}/processing`)
    const { jobs } = read.value as {
      jobs: {
        questions: { id: string; state: string; revision: string; blocks_approval?: true }[]
      }[]
    }
    return jobs.flatMap((job) => job.questions).find((item) => item.id === questionId)!
  }

  async function answer(batch: Batch, questionId: string, attemptId: string, revision = '1') {
    const { fixture, batchId } = batch
    const { digest } = await inputOf(fixture, attemptId)
    const answered = await fixture.http(`/batches/${batchId}/questions/${questionId}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: revision,
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: attemptId,
      input_sha256: digest,
      steps: [{ step_id: 'state', value: { kind: 'text', text: 'Yes, sealed.' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
  }

  test('a marked question blocks its lot until it is answered, and an unmarked one never does', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const led = await stageJob(batch, 'led 0603 red', 'research')
    const token = await running(batch.fixture, research.attemptId)
    const ledToken = await running(batch.fixture, led.attemptId)

    const plain = await asked(batch, ledToken, question(led.lot.id, { blocks_approval: false }))
    assert.deepEqual(await sessionIssues(batch, led.lot.id), [])
    assert.isUndefined((await shown(batch, plain.id!)).blocks_approval)

    const blocking = await asked(batch, token, question(research.lot.id, { blocks_approval: true }))
    assert.deepEqual(await sessionIssues(batch, research.lot.id), ['question_unanswered'])
    assert.deepEqual(await sessionIssues(batch, led.lot.id), [])
    assert.isTrue((await shown(batch, blocking.id!)).blocks_approval)
    // The sealed question is the same with the mark or without.
    const sealed = await batch.fixture.db.pool.query<{ spec: object }>(
      "SELECT convert_from(spec_bytes,'UTF8')::jsonb AS spec FROM processing_question WHERE id=$1",
      [blocking.id],
    )
    assert.notProperty(sealed.rows[0].spec, 'blocks_approval')

    await answer(batch, blocking.id!, research.attemptId)
    assert.deepEqual(await sessionIssues(batch, research.lot.id), [])
    assert.isUndefined((await shown(batch, blocking.id!)).blocks_approval)
  })

  test('a blocking repeat marks the open question it matches, and an answered one blocks nothing', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const researcher = await running(batch.fixture, research.attemptId)
    const imager = await running(batch.fixture, images.attemptId)
    const lotId = research.lot.id

    const open = await asked(batch, researcher, question(lotId))
    assert.deepEqual(await sessionIssues(batch, lotId), [])
    const repeat = await asked(batch, imager, question(lotId, { blocks_approval: true }))
    assert.strictEqual(repeat.id, open.id)
    assert.deepEqual(await sessionIssues(batch, lotId), ['question_unanswered'])
    // Marked again, it is the same question still blocking.
    const twice = await asked(batch, imager, question(lotId, { blocks_approval: true }))
    assert.strictEqual(twice.id, open.id)
    // A repeat without the mark leaves it, and the revision an operator is answering still holds.
    await asked(batch, researcher, question(lotId))
    assert.deepEqual(await sessionIssues(batch, lotId), ['question_unanswered'])
    assert.strictEqual((await shown(batch, open.id!)).revision, '1')

    await answer(batch, open.id!, research.attemptId)
    const late = await asked(batch, imager, question(lotId, { blocks_approval: true }))
    assert.strictEqual(late.id, open.id)
    assert.ok((late.existing_question as { answer: object | null }).answer)
    assert.deepEqual(await sessionIssues(batch, lotId), [])
  })

  test('a question that closes unanswered stops blocking, and its replacement carries its own mark', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const lotId = research.lot.id
    const token = await running(fixture, research.attemptId)
    const first = await asked(batch, token, question(lotId, { blocks_approval: true }))
    const second = await asked(batch, token, question(lotId, { replaces: first.id }))
    assert.deepEqual(await sessionIssues(batch, lotId), [])
    await asked(batch, token, question(lotId, { replaces: second.id, blocks_approval: true }))
    assert.deepEqual(await sessionIssues(batch, lotId), ['question_unanswered'])

    await requeueLot(
      fixture,
      batchId,
      lotId,
      'research',
      { outcome: null, mode: { stage: 'research', mode: 'full' } },
      [],
    )
    assert.deepEqual(await sessionIssues(batch, lotId), [])
  })

  test('the lead may block on any live lot, and never on a Part, the batch or a retired lot', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const lead = await running(batch.fixture, batch.leadAttempt)
    const lot = await batch.lot('led 0603 red')
    const { parts } = await edit(batch.fixture, batch.batchId, { kind: 'add_part', label: 'LED' })

    for (const subject of [parts[0].id, null]) {
      const refused = await result(
        tools(batch).ask(lead, question(subject, { blocks_approval: true })),
      )
      assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
      assert.deepEqual(
        refused.issues?.map((issue) => issue.path),
        ['/blocks_approval'],
      )
      await asked(batch, lead, question(subject, { blocks_approval: false }))
    }
    await asked(batch, lead, question(lot.id, { blocks_approval: true }))
    assert.deepEqual(await sessionIssues(batch, lot.id), ['question_unanswered'])

    await splitLot(batch, lot.id)
    const retired = await result(
      tools(batch).ask(lead, question(lot.id, { blocks_approval: true })),
    )
    assert.strictEqual(retired.error, 'validation_failed', JSON.stringify(retired))
    assert.deepEqual(await sessionIssues(batch, lot.id), [])
  })

  test('an earlier session cannot ask one', async (t) => {
    const batch = await formedBatch(t)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const lot = await batch.lot('led 0603 red')
    const refused = await result(
      tools(batch).ask(lead, question(lot.id, { blocks_approval: true })),
    )
    assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
    await asked(batch, lead, question(lot.id))
  })
})
