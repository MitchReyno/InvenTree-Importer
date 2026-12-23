import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { processingActivity } from '#/processing/read.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeProcessingRead } from '#test/support/fake-processing-read.ts'
import { processingHeaderWork } from './processing.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const ASKED = testId('5', 1)

/** The header's Processing work, seen from the batch or from no batch. */
async function world(setup?: Parameters<typeof fakeProcessingRead>[0]) {
  const state = {
    /** The batches with something waiting, and whether it is a question. */
    waiting: [] as { batch_id: string; asks: boolean }[],
    limit: 0,
  }
  const fake = await fakeProcessingRead({
    ...setup,
    routes: [
      // `selectWaitingBatches`, the operator's questions first
      {
        match: 'bool_or(w.asks) AS asks',
        reply: ([, , , , , open, limit]) => {
          state.limit = Number(limit)
          return state.waiting.filter(({ batch_id }) => batch_id !== open)
        },
      },
    ],
  })
  const work = async (batchId?: string, paused?: string[]) =>
    processingHeaderWork(
      fake.client,
      fake.config,
      await processingActivity(fake.client, fake.config),
      batchId,
      paused,
    )
  return { ...fake, seen: state, work }
}

describe('processing.service', () => {
  test('lists the open batch’s jobs, and counts its lots by step', async () => {
    const { attempt, work } = await world({ questions: [{ id: ASKED, lot: FIRST.lot }] })

    const seen = await work(BATCH)

    assert.deepEqual(
      seen.work.map(({ id }) => id),
      [FIRST.job, SECOND.job],
    )
    assert.deepEqual(seen.work[0], {
      kind: 'processing',
      id: FIRST.job,
      batch_id: BATCH,
      attempt_id: attempt,
      stage: 'research',
      state: 'running',
      input_current: true,
      blocked_code: null,
      steps: [{ stage: 'research', state: 'running' }],
      steps_complete: false,
    })
    const [steps] = seen.batchSteps
    assert.deepInclude(steps, { batch_id: BATCH, paused: false, lots: 3 })
    assert.property(steps, 'match_work')
    assert.deepInclude(steps!.steps.research, { questions: 1, running: 2, queued: 1 })
  })

  test('from elsewhere lists the same work once, with what it is waiting on', async () => {
    const { find, job, attempt, work } = await world()
    for (const { job: id } of [FIRST, SECOND]) {
      job(id)!.state = 'interrupted'
    }
    const [session] = find('agent_session', { attempt_id: attempt })

    for (const [state, unresumable] of [
      ['interrupted', false],
      ['resume_unavailable', true],
    ] as const) {
      session!.session_state = state
      for (const from of [undefined, BATCH]) {
        const seen = await work(from)
        assert.lengthOf(seen.work, 2)
        assert.strictEqual('resume_unavailable' in seen.work[0]!, unresumable, `${state} ${from}`)
        assert.lengthOf(seen.batchSteps, 1)
      }
    }
  })

  test('a batch with only lots waiting is counted, though it lists no work', async () => {
    const { job, seen, work } = await world()
    for (const { job: id } of [FIRST, SECOND]) {
      job(id)!.state = 'ready'
    }
    assert.deepEqual((await work()).batchSteps, [])

    seen.waiting = [{ batch_id: BATCH, asks: false }]
    const waiting = await work()

    assert.deepEqual([waiting.work.length, waiting.waitingTruncated], [0, false])
    assert.deepEqual(
      waiting.batchSteps.map(({ batch_id }) => batch_id),
      [BATCH],
    )
    assert.strictEqual(job(THIRD.job)!.state, 'unclaimed')
  })

  test('a paused batch is counted last, and one counted already is not again', async () => {
    const { facts, seen, work } = await world()
    facts.paused = true
    seen.waiting = [{ batch_id: BATCH, asks: true }]

    const { batchSteps } = await work(undefined, [BATCH])

    assert.lengthOf(batchSteps, 1)
    assert.isTrue(batchSteps[0]!.paused)
  })

  test('a job whose stage is gone is a fault, not work of no stage', async () => {
    const { client, config } = await world()
    const activity = {
      truncated: false,
      jobs: [
        {
          batch_id: BATCH,
          job_id: testId('2', 9),
          attempt_id: testId('a', 9),
          state: 'running' as const,
          input_current: true,
        },
      ],
    }

    await expect(processingHeaderWork(client, config, activity)).rejects.toThrow(
      'header_job_stage_missing',
    )
  })
})
