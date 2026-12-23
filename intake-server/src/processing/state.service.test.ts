import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import {
  attempt,
  fakeLotGroup,
  GROUP,
  LOTS,
  membership,
} from '../../tests/support/fake-lot-group.ts'
import {
  canCancelProcessingAttempt,
  lockProcessingAttempt,
  requireLotJob,
  transitionAttempt,
} from './state.service.ts'

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const OLD = testId('a', 9)

async function world() {
  const fake = fakeLotGroup()
  fake.tables.processing_attempt!.push(attempt(OLD, SECOND.job, { state: 'interrupted' }))
  fake.tables.processing_attempt_lot!.push(membership(OLD, SECOND.job, SECOND.input))
  const client = await fake.pool.connect()
  const jobs = () => LOTS.map(({ job }) => fake.stateOf('processing_job', job))
  return { ...fake, client, jobs }
}

describe('state.service', () => {
  describe('an attempt is locked with its job', () => {
    test('and carries the lot’s own input', async () => {
      const { client } = await world()

      const { job, attempt: found } = await lockProcessingAttempt(client, SECOND.job, GROUP.attempt)

      assert.deepInclude(job, { id: SECOND.job, subject_id: SECOND.lot, stage: 'research' })
      assert.deepInclude(found, { id: GROUP.attempt, job_id: FIRST.job, input_id: SECOND.input })
    })

    test('unless there is no such job, or the job has no part in it', async () => {
      const { client } = await world()

      await expect(
        lockProcessingAttempt(client, testId('2', 9), GROUP.attempt),
      ).rejects.toMatchObject({ code: 'job_not_found', statusCode: 404 })
      await expect(lockProcessingAttempt(client, FIRST.job, OLD)).rejects.toMatchObject({
        code: 'attempt_not_found',
        statusCode: 404,
      })
    })
  })

  describe('a change of state', () => {
    test('is followed by the job and the group’s other active lots', async () => {
      const { client, find, jobs, stateOf } = await world()
      Object.assign(find('processing_attempt_lot', { job_id: THIRD.job })[0]!, {
        state: 'cancelled',
      })
      const { job, attempt: found } = await lockProcessingAttempt(client, FIRST.job, GROUP.attempt)

      await transitionAttempt(client, job, found, 'waiting_for_user')

      assert.strictEqual(stateOf('processing_attempt', GROUP.attempt), 'waiting_for_user')
      assert.deepEqual(jobs(), ['waiting_for_user', 'waiting_for_user', 'running'])
      assert.strictEqual(String(find('processing_job', { id: FIRST.job })[0]!.revision), '2')
    })

    test('leaves a lot that left the group, though it still points there', async () => {
      const { client, find, jobs } = await world()
      Object.assign(
        find('processing_attempt_lot', { job_id: SECOND.job, attempt_id: GROUP.attempt })[0]!,
        { state: 'cancelled' },
      )
      const { job, attempt: found } = await lockProcessingAttempt(client, SECOND.job, GROUP.attempt)

      await transitionAttempt(client, job, found, 'ready')

      assert.deepEqual(jobs(), ['ready', 'running', 'ready'])
    })

    test('of an old attempt never moves the job', async () => {
      const { client, jobs, stateOf } = await world()
      const { job, attempt: found } = await lockProcessingAttempt(client, SECOND.job, OLD)

      await transitionAttempt(client, job, found, 'failed')

      assert.strictEqual(stateOf('processing_attempt', OLD), 'failed')
      assert.deepEqual(jobs(), ['running', 'running', 'running'])
    })
  })

  describe('an attempt can be cancelled', () => {
    const asked = async (jobState: string, attemptState: string, archived = false) => {
      const { client } = await world()
      return canCancelProcessingAttempt(
        client,
        { id: SECOND.job, current_attempt_id: GROUP.attempt, state: jobState as never },
        { id: GROUP.attempt, state: attemptState as never },
        archived,
      )
    }

    test('while it and its job are unfinished, in a live batch', async () => {
      assert.isTrue(await asked('running', 'running'))
      assert.isTrue(await asked('interrupted', 'queued'))
      assert.isFalse(await asked('ready', 'running'))
      assert.isFalse(await asked('running', 'cancelled'))
      assert.isFalse(await asked('running', 'running', true))
    })

    test('only as its job’s current attempt', async () => {
      const { client } = await world()

      const allowed = await canCancelProcessingAttempt(
        client,
        { id: SECOND.job, current_attempt_id: GROUP.attempt, state: 'running' },
        { id: OLD, state: 'interrupted' },
        false,
      )

      assert.isFalse(allowed)
    })

    test('once finished, only for a lot its group still holds for the operator', async () => {
      assert.isTrue(await asked('waiting_for_user', 'ready'))
      assert.isFalse(await asked('running', 'ready'))
      assert.isFalse(await asked('waiting_for_user', 'failed'))

      const { client, find } = await world()
      Object.assign(
        find('processing_attempt_lot', { job_id: SECOND.job, attempt_id: GROUP.attempt })[0]!,
        { state: 'released' },
      )
      const allowed = await canCancelProcessingAttempt(
        client,
        { id: SECOND.job, current_attempt_id: GROUP.attempt, state: 'waiting_for_user' },
        { id: GROUP.attempt, state: 'ready' },
        false,
      )
      assert.isFalse(allowed)
    })
  })

  test('only a lot’s own stage is a lot job', () => {
    const job = {
      id: FIRST.job,
      batch_id: testId('b', 1),
      subject_id: FIRST.lot,
      stage: 'images' as const,
      revision: '1',
      current_attempt_id: null,
      state: 'unclaimed' as const,
    }
    const refused = expect.objectContaining({
      code: 'unsupported_processing_stage',
      statusCode: 422,
    })

    assert.strictEqual(requireLotJob(job), job)
    expect(() => requireLotJob({ ...job, subject_id: null, stage: 'examine' })).toThrow(refused)
  })
})
