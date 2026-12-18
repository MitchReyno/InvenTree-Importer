import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'

useSystemClock()

describe('operator-retirement', () => {
  type Batch = Awaited<ReturnType<typeof formedBatch>>
  type Question = ProcessingSnapshotDto['jobs'][number]['questions'][number]

  const LED = 'led 0603 red'

  async function read(batch: Batch): Promise<ProcessingSnapshotDto> {
    const response = await batch.fixture.http(`/batches/${batch.batchId}/processing`)
    assert.strictEqual(response.status, 200, JSON.stringify(response.value))
    return response.value as ProcessingSnapshotDto
  }

  /** Trusted setup through the real operator restructure command; Processing sees only capture. */
  async function retire(batch: Batch, lotId: string): Promise<CaptureSnapshotDto> {
    const { fixture, batchId } = batch
    const current = await batch.read()
    const result = await operatorReviewService(fixture.db.pool, fixture.config).restructure(
      batchId,
      randomUUID(),
      {
        expected_revision: current.revision,
        preview: false,
        change: {
          kind: 'split_lot',
          lot_id: lotId,
          children: [
            { label: 'Half one', quantity: '10' },
            { label: 'Half two', quantity: '10' },
          ],
        },
      },
    )
    assert.strictEqual(result.status, 'applied')
    const retired = await batch.read()
    assert.strictEqual(retired.lots.find((lot) => lot.id === lotId)?.retired, true)
    return retired
  }

  async function research(batch: Batch, lotId: string) {
    const row = (await batch.successors(lotId)).find((successor) => successor.stage === 'research')
    assert.ok(row)
    return row
  }

  /** Runs the Research session until it waits on the question its script asks. */
  async function openQuestion(batch: Batch, attemptId: string, jobId: string) {
    const turn = await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const job = (await read(batch)).jobs.find((item) => item.id === jobId)
    assert.ok(job)
    assert.strictEqual(job.questions.length, 1)
    assert.strictEqual(job.questions[0].state, 'open')
    return job.questions[0]
  }

  /** Answers both steps the synthetic Research session asks (`synthetic-turn.ts`). */
  function answerTo(question: Question, captureRevision: string) {
    return {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: question.revision,
      expected_capture_revision: captureRevision,
      attempt_id: question.attempt_id,
      input_sha256: question.input_sha256,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '20', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    }
  }

  async function attemptState(batch: Batch, attemptId: string) {
    const result = await batch.fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [attemptId],
    )
    return result.rows[0].state
  }

  test('a queued attempt for a lot retired before its first turn ends without running', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const lot = await batch.lot(LED)
    const queued = await research(batch, lot.id)
    assert.strictEqual(queued.attempt_state, 'queued')

    await retire(batch, lot.id)
    await runSessionTurn(batch.deps, queued.attempt_id, new AbortController().signal)

    // The claim takes the retired lot out of its group, which ends a group of one.
    assert.strictEqual(await attemptState(batch, queued.attempt_id), 'cancelled')
    const session = await batch.fixture.db.pool.query<{ turn_count: string }>(
      'SELECT turn_count::text FROM agent_session WHERE attempt_id=$1',
      [queued.attempt_id],
    )
    assert.deepEqual(session.rows, [{ turn_count: '0' }])
    const job = (await read(batch)).jobs.find((item) => item.id === queued.job_id)
    assert.strictEqual(job?.state, 'superseded')
  })

  test('a retired lot’s open question refuses its answer and keeps retained history readable', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const lot = await batch.lot(LED)
    const asking = await research(batch, lot.id)
    const open = await openQuestion(batch, asking.attempt_id, asking.job_id)
    const proposalsBefore = (await read(batch)).jobs.find((item) => item.id === asking.job_id)!
      .proposals.length
    const quantityBefore = lot.quantity

    const retired = await retire(batch, lot.id)
    const refused = await fixture.http(
      `/batches/${batchId}/questions/${open.id}/answers`,
      answerTo(open, retired.revision),
    )

    assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
    assert.strictEqual((refused.value as { code: string }).code, 'lot_retired')
    const waiting = (await read(batch)).jobs.find((item) => item.id === asking.job_id)
    assert.ok(waiting)
    assert.strictEqual(waiting.questions[0].state, 'open')
    assert.deepEqual(waiting.start_fresh, { allowed: false, reason: 'subject_retired' })
    assert.strictEqual(waiting.proposals.length, proposalsBefore, 'retained proposals stay listed')
    assert.deepEqual(
      (await batch.read()).lots.find((item) => item.id === lot.id)!.quantity,
      quantityBefore,
      'a refused answer writes nothing',
    )
  })

  test('exact redelivery of a start and an answer committed before retirement adopts the original receipt', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const lot = await batch.lot(LED)
    const body = {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: (await batch.read()).revision,
      subject_ids: [lot.id],
      stages: ['research'],
    }
    const startKey = randomUUID()
    const started = await fixture.http(`/batches/${batchId}/processing`, body, startKey)
    assert.strictEqual(started.status, 202, JSON.stringify(started.value))
    const asking = await research(batch, lot.id)
    const open = await openQuestion(batch, asking.attempt_id, asking.job_id)
    const answer = answerTo(open, (await batch.read()).revision)
    const answerKey = randomUUID()
    const path = `/batches/${batchId}/questions/${open.id}/answers`
    const answered = await fixture.http(path, answer, answerKey)
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    await retire(batch, lot.id)
    const attemptCount = async () =>
      (await fixture.db.pool.query<{ count: string }>('SELECT count(*) FROM processing_attempt'))
        .rows[0].count
    const attemptsBefore = await attemptCount()

    const restart = await fixture.http(`/batches/${batchId}/processing`, body, startKey)
    const reanswer = await fixture.http(path, answer, answerKey)

    assert.deepEqual(restart, started)
    assert.deepEqual(reanswer, answered)
    assert.strictEqual(await attemptCount(), attemptsBefore, 'no new work')
  })
})
