import type { ProcessingStartDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { captureLogs } from '#test/support/logs.ts'
import { cancelProcessing, startProcessing } from './jobs.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]

/** Three lots Match has cleared: their Research waits for a group, their Images not started. */
function world(t: TestContext, setup?: Parameters<typeof fakeLotClaim>[0]) {
  const logs = captureLogs(t)
  const state = { waiting: false }
  const fake = fakeLotClaim({
    ...setup,
    routes: [
      // `selectAwaitingFirstExamine`
      { match: 'AS waiting', reply: () => [{ waiting: state.waiting }] },
    ],
  })
  const start = (change: Partial<ProcessingStartDto> = {}, key = 'start') =>
    startProcessing(fake.pool, fake.config, BATCH, key, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: '2',
      subject_ids: [FIRST.lot],
      stages: ['images'],
      ...change,
    } as ProcessingStartDto) as Promise<{
      schema_version: string
      batch_id: string
      job_ids: string[]
      attempt_ids: string[]
    }>
  /** Cancels a job as it stands now, or as `change` says the operator last saw it. */
  const cancel = (id: string, change: object = {}, key = `cancel ${id}`) => {
    const { current_attempt_id, revision } = fake.job(id)!
    return cancelProcessing(fake.pool, fake.config, BATCH, id, key, {
      expected_revision: String(revision),
      ...(current_attempt_id ? { attempt_id: String(current_attempt_id) } : {}),
      ...change,
    })
  }
  const images = () =>
    fake.find('processing_job', { stage: 'images' }).map(({ subject_id }) => subject_id)
  const events = () => fake.tables.ui_event!.length
  /** The three Research jobs share one session, as a claim makes it. */
  const claimed = async () => {
    assert.strictEqual(await fake.claim(), 1)
    assert.deepEqual(logs.records, [])
    return String(fake.job(FIRST.job)!.current_attempt_id)
  }
  return { ...fake, awaiting: state, cancel, claimed, events, images, start }
}

describe('jobs.service', () => {
  describe('starting', () => {
    test('queues each lot Match allows, once for each request', async (t) => {
      const { events, images, start } = world(t)

      const receipt = await start({ subject_ids: [SECOND.lot, FIRST.lot] })

      assert.deepInclude(receipt, {
        schema_version: 'bench-intake-processing-receipt/2',
        batch_id: BATCH,
        attempt_ids: [],
      })
      assert.lengthOf(receipt.job_ids, 2)
      assert.deepEqual(images(), [FIRST.lot, SECOND.lot])
      assert.strictEqual(events(), 1)

      assert.deepEqual(await start({ subject_ids: [SECOND.lot, FIRST.lot] }), receipt)
      assert.lengthOf(images(), 2)
      await expect(start({ subject_ids: [THIRD.lot] })).rejects.toThrow('payload_conflict')
      assert.lengthOf(images(), 2, 'the same key is not another request')
    })

    test('is refused before it writes, saying why', async (t) => {
      const refusal = async (
        change: Partial<ProcessingStartDto>,
        { awaiting = false, batch = {} } = {},
      ) => {
        const setup = world(t, { batch })
        setup.awaiting.waiting = awaiting
        const code = await setup.start(change).then(
          () => 'started',
          (error: { code?: string }) => error.code,
        )
        assert.strictEqual(setup.images().length, code === 'started' ? 1 : 0, code)
        return code
      }

      assert.strictEqual(await refusal({}), 'started')
      assert.strictEqual(await refusal({ expected_capture_revision: '1' }), 'revision_conflict')
      assert.strictEqual(await refusal({}, { batch: { archived: true } }), 'batch_archived')
      assert.strictEqual(
        await refusal({}, { batch: { retiredLots: [FIRST.lot] } }),
        'subject_retired',
      )
      assert.strictEqual(await refusal({ stages: ['inventory'] }), 'unsupported_processing_stage')
      assert.strictEqual(await refusal({}, { awaiting: true }), 'match_waiting')
    })
  })

  describe('cancelling', () => {
    test('a lot still waiting takes it out of the queue', async (t) => {
      const { cancel, claim, events, groups, states } = world(t)

      assert.deepInclude(await cancel(SECOND.job), { job_ids: [SECOND.job], attempt_ids: [] })

      assert.deepEqual(states(), ['unclaimed', 'cancelled', 'unclaimed'])
      assert.strictEqual(events(), 1)
      await claim()
      assert.lengthOf(groups()[0]!, 2, 'no session takes it')
      await expect(cancel(SECOND.job, {}, 'again')).rejects.toMatchObject({
        code: 'attempt_terminal',
      })
    })

    test('one lot of a session leaves the others at work', async (t) => {
      const { cancel, claimed, find, stateOf, states } = world(t)
      const attempt = await claimed()

      assert.deepInclude(await cancel(SECOND.job), {
        job_ids: [SECOND.job],
        attempt_ids: [attempt],
      })

      assert.deepEqual(states(), ['queued', 'cancelled', 'queued'])
      assert.strictEqual(stateOf('processing_attempt', attempt), 'queued')
      assert.strictEqual(
        find('processing_attempt_lot', { attempt_id: attempt, job_id: SECOND.job })[0]!.state,
        'cancelled',
      )
    })

    test('a session’s last lot ends the session', async (t) => {
      const { cancel, claimed, stateOf, states } = world(t)
      const attempt = await claimed()

      await cancel(FIRST.job)
      await cancel(SECOND.job)
      assert.strictEqual(stateOf('processing_attempt', attempt), 'queued')
      await cancel(THIRD.job)

      assert.deepEqual(states(), ['cancelled', 'cancelled', 'cancelled'])
      assert.strictEqual(stateOf('processing_attempt', attempt), 'cancelled')
    })

    test('work that finished, or moved on since the operator saw it, is refused', async (t) => {
      const { cancel, claimed, find, job, states } = world(t)
      const attempt_id = await claimed()

      for (const seen of [{ expected_revision: '99' }, { attempt_id: testId('a', 9) }]) {
        await expect(cancel(FIRST.job, seen, JSON.stringify(seen))).rejects.toMatchObject({
          code: 'stale_attempt',
          statusCode: 412,
        })
      }
      // As `finishLotWork` leaves a lot whose group goes on
      job(FIRST.job)!.state = 'superseded'
      Object.assign(find('processing_attempt_lot', { attempt_id, job_id: FIRST.job })[0]!, {
        state: 'finished',
        ended_at: 'now',
      })
      await expect(cancel(FIRST.job)).rejects.toMatchObject({ code: 'attempt_terminal' })
      assert.deepEqual(states(), ['superseded', 'queued', 'queued'])
    })

    test('a job of no such batch, or in an archived one, is refused', async (t) => {
      const { cancel, pool, config } = world(t)
      const nowhere = cancelProcessing(pool, config, BATCH, testId('2', 9), 'none', {
        expected_revision: '1',
      })
      await expect(nowhere).rejects.toMatchObject({ code: 'not_found', statusCode: 404 })
      await cancel(FIRST.job)

      const archived = world(t, { batch: { archived: true } })
      await expect(archived.cancel(FIRST.job)).rejects.toMatchObject({ code: 'batch_archived' })
    })
  })
})
