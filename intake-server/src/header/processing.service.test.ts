import { DecodeError } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { DatabaseError } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { CaptureError } from '#/capture/model.ts'
import { fieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { processingActivity } from '#/processing/read.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeProcessingRead } from '#test/support/fake-processing-read.ts'
import type { FakePhoto } from '#test/support/fake-media-batch.ts'
import { captureLogs } from '#test/support/logs.ts'
import { batchesToCount, processingHeaderWork } from './processing.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const ASKED = testId('5', 1)
/** A batch whose own rows can't be read; every other answers as the fake batch. */
const UNREADABLE = testId('b', 71)
/** The fake batch's stream head. */
const HEAD = '7'

/** The header's Processing work, seen from the batch or from no batch. */
async function world(setup?: Parameters<typeof fakeProcessingRead>[0]) {
  const state = {
    /** The batches with something waiting, and whether it is a question. */
    waiting: [] as { batch_id: string; asks: boolean }[],
    /** The batches with a doubtful value, and how many fields each still asks about. */
    doubtful: new Map<string, number>(),
    /** What reading the unreadable batch's rows fails with. */
    refusal: new DecodeError('retained_bytes_corrupt') as Error,
  }
  const memory = fieldQuestionMemory()
  const fake = await fakeProcessingRead({
    ...setup,
    routes: [
      // `selectWaitingBatches`, the operator's questions first
      {
        match: 'bool_or(w.asks) AS asks',
        reply: ([, , , , , open]) => state.waiting.filter(({ batch_id }) => batch_id !== open),
      },
      // `selectDoubtfulBatches`
      {
        match: 'WITH record AS MATERIALIZED',
        reply: ([, , , , open]) =>
          [...state.doubtful]
            .filter(([batch_id]) => batch_id !== open)
            .map(([batch_id, asked]) => {
              memory.record(batch_id, HEAD, asked)
              return { batch_id, head: HEAD }
            }),
      },
    ],
  })
  const query = fake.client.query.bind(fake.client) as (
    ...args: readonly unknown[]
  ) => Promise<unknown>
  fake.client.query = (async (...args: readonly unknown[]) => {
    const values = (args[1] ?? (args[0] as { values?: unknown[] }).values ?? []) as unknown[]
    if (values[0] === UNREADABLE) {
      throw state.refusal
    }
    return query(...args)
  }) as typeof fake.client.query
  const work = async (batchId?: string, paused?: string[]) =>
    processingHeaderWork(
      fake.client,
      fake.config,
      await processingActivity(fake.client, fake.config),
      batchId,
      paused,
      memory,
    )
  return { ...fake, seen: state, work }
}

describe('processing.service', () => {
  describe('a batch whose records can’t be read', () => {
    test('is left out of the counts, and more are said to wait', async (t) => {
      const { records } = captureLogs(t)
      const { seen, work } = await world()
      seen.waiting = [
        { batch_id: UNREADABLE, asks: true },
        { batch_id: BATCH, asks: true },
      ]

      const read = await work()

      assert.deepEqual(
        read.batchSteps.map(({ batch_id }) => batch_id),
        [BATCH],
      )
      assert.lengthOf(read.work, 2)
      assert.isTrue(read.waitingTruncated)
      assert.isFalse(read.unread)
      assert.deepEqual(
        records.map(({ batch_id }) => batch_id),
        [UNREADABLE],
      )
    })

    test('is still listed when it is paused, so no more are said to wait', async (t) => {
      const { records } = captureLogs(t)
      const { work } = await world()

      const read = await work(undefined, [UNREADABLE])

      assert.lengthOf(records, 1)
      assert.lengthOf(read.batchSteps, 1)
      assert.isFalse(read.waitingTruncated)
    })

    test('fails the whole read when it was the database that refused', async () => {
      const { seen, work } = await world()
      seen.refusal = new DatabaseError('canceling statement due to statement timeout', 1, 'error')
      seen.waiting = [{ batch_id: UNREADABLE, asks: true }]

      await expect(work()).rejects.toBe(seen.refusal)
      await expect(work(UNREADABLE)).rejects.toBe(seen.refusal)
    })

    test('fails the whole read when it isn’t there at all', async () => {
      const { seen, work } = await world()
      seen.refusal = new CaptureError(404, 'not_found')

      await expect(work(UNREADABLE)).rejects.toBe(seen.refusal)
    })

    test('open, leaves the other batches listed and says its own work is missing', async (t) => {
      captureLogs(t)
      const { work } = await world()

      const read = await work(UNREADABLE)

      assert.lengthOf(read.work, 2)
      assert.deepEqual(
        read.batchSteps.map(({ batch_id }) => batch_id),
        [BATCH],
      )
      assert.isTrue(read.unread)
    })

    test('has its jobs left out of the account’s activity, which says it is partial', async (t) => {
      captureLogs(t)
      const { client, config, tables } = await world()
      for (const input of tables.processing_input!) {
        input.manifest_bytes = Buffer.from('{}')
      }

      assert.deepEqual(await processingActivity(client, config), { jobs: [], truncated: true })
    })
  })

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

  test('a lot that reads as superseded isn’t shown as current, though its group goes on', async () => {
    const decoding: FakePhoto = { n: 3, lots: [THIRD.lot], state: null }
    const { work } = await world({
      batch: { photos: [{ n: 1, lots: [FIRST.lot] }, { n: 2, lots: [SECOND.lot] }, decoding] },
    })
    decoding.lots = [SECOND.lot, THIRD.lot]

    const seen = await work(BATCH)

    assert.deepEqual(
      seen.work.map((entry) => [
        entry.id,
        'state' in entry && entry.state,
        'input_current' in entry && entry.input_current,
      ]),
      [
        [FIRST.job, 'running', true],
        [SECOND.job, 'superseded', null],
      ],
    )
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

  test('a lot whose wait ended without a session counts as failed in its step', async () => {
    const { job, work } = await world()
    Object.assign(job(FIRST.job)!, { state: 'failed', current_attempt_id: null })

    const [{ steps }] = (await work()).batchSteps

    assert.deepInclude(steps.research, { failed: 1, running: 1, queued: 1 })
  })

  test('a batch with only a field question is counted, and one whose question was answered is not', async () => {
    const { job, seen, work } = await world()
    for (const { job: id } of [FIRST, SECOND]) {
      job(id)!.state = 'ready'
    }
    seen.doubtful.set(BATCH, 2)

    const asking = await work()
    assert.deepEqual(
      asking.batchSteps.map(({ batch_id, steps }) => [batch_id, steps.examine.questions]),
      [[BATCH, 2]],
    )
    assert.isFalse(asking.waitingTruncated)

    seen.doubtful.set(BATCH, 0)
    assert.deepEqual((await work()).batchSteps, [])
  })

  test('a paused batch is counted, and one counted already is not again', async () => {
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

describe('batchesToCount', () => {
  const none = { asking: [], active: [], fields: [], unchecked: [], queued: [], paused: [] }

  test('counts a match question, then work, a field question, a waiting lot and a pause', () => {
    const found = {
      ...none,
      asking: ['match'],
      active: ['working'],
      fields: ['field', 'working'],
      queued: ['queued', 'field'],
      paused: ['paused'],
    }

    assert.deepEqual(batchesToCount(5, found), {
      counted: ['match', 'working', 'field', 'queued', 'paused'],
      truncated: false,
    })
    assert.deepEqual(batchesToCount(3, found), {
      counted: ['match', 'working', 'field'],
      truncated: true,
    })
  })

  test('says more wait for a field question that did not fit or was not worked out', () => {
    const active = ['one', 'two']
    assert.isTrue(batchesToCount(2, { ...none, active, fields: ['field'] }).truncated)
    assert.isTrue(batchesToCount(5, { ...none, active, unchecked: ['field'] }).truncated)
    // The popover lists a paused batch and one at work, counted or not.
    const paused = ['field']
    assert.isFalse(batchesToCount(2, { ...none, active, fields: ['field'], paused }).truncated)
    assert.isFalse(batchesToCount(2, { ...none, active, unchecked: ['field'], paused }).truncated)
    assert.isFalse(batchesToCount(1, { ...none, active }).truncated)
  })
})
