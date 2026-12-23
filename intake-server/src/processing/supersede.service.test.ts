import { useSystemClock } from '#test/support/clocks.ts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { attempt, fakeLotGroup, GROUP, LOTS, membership } from '#test/support/fake-lot-group.ts'
import { supersedeJobAttempts } from './supersede.service.ts'

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const OWN = testId('a', 9)

async function world() {
  const fake = fakeLotGroup()
  return { ...fake, client: await fake.pool.connect() }
}

useSystemClock()

describe('supersede.service', () => {
  test('a lot leaves its group, which goes on for the others', async () => {
    const { client, members, stateOf, told } = await world()

    await supersedeJobAttempts(client, SECOND.job)

    assert.deepEqual(members(), ['active', 'released', 'active'])
    assert.strictEqual(stateOf('processing_attempt', GROUP.attempt), 'running')
    assert.deepEqual(told()[0]!.changes, [
      { kind: 'lot_left', lot_id: SECOND.lot, why: 'released' },
    ])
  })

  test('the last lot to leave ends the group', async () => {
    const { client, members, stateOf, told } = await world()
    for (const { job } of [FIRST, SECOND]) {
      await supersedeJobAttempts(client, job, 'cancelled')
    }
    const before = told().length

    await supersedeJobAttempts(client, THIRD.job, 'finished')

    assert.deepEqual(members(), ['cancelled', 'cancelled', 'finished'])
    assert.strictEqual(stateOf('processing_attempt', GROUP.attempt), 'superseded')
    assert.lengthOf(told(), before)
  })

  test('a finished group lets a lot go and stays finished', async () => {
    const { client, find, members, stateOf } = await world()
    find('processing_attempt', { id: GROUP.attempt })[0]!.state = 'ready'

    for (const { job } of LOTS) {
      await supersedeJobAttempts(client, job)
    }

    assert.deepEqual(members(), ['released', 'released', 'released'])
    assert.strictEqual(stateOf('processing_attempt', GROUP.attempt), 'ready')
  })

  test('a session of the lot’s own ends, with its membership and open questions', async () => {
    const { client, stateOf, tables } = await world()
    tables.processing_attempt = [
      attempt(OWN, SECOND.job, { number: '2', state: 'waiting_for_user' }),
      attempt(testId('a', 8), SECOND.job, { state: 'failed' }),
      attempt(testId('a', 7), FIRST.job),
    ]
    tables.processing_attempt_lot = [
      membership(OWN, SECOND.job, SECOND.input),
      { ...membership(testId('a', 8), SECOND.job, SECOND.input), state: 'failed', ended_at: 'now' },
      membership(testId('a', 7), FIRST.job, FIRST.input),
    ]
    tables.processing_lot_group = []
    tables.agent_session = []
    tables.processing_job = tables.processing_job!.slice(0, 2)
    tables.processing_job[0]!.current_attempt_id = testId('a', 7)
    tables.processing_job[1]!.current_attempt_id = OWN
    tables.processing_question!.push(
      { id: testId('5', 1), job_id: SECOND.job, attempt_id: OWN, state: 'open', revision: '1' },
      { id: testId('5', 2), job_id: SECOND.job, attempt_id: OWN, state: 'answered', revision: '1' },
      {
        id: testId('5', 3),
        job_id: FIRST.job,
        attempt_id: testId('a', 7),
        state: 'open',
        revision: '1',
      },
    )

    await supersedeJobAttempts(client, SECOND.job)

    const attempts = [OWN, testId('a', 8), testId('a', 7)]
    assert.deepEqual(
      attempts.map((id) => stateOf('processing_attempt', id)),
      ['superseded', 'failed', 'running'],
    )
    assert.deepEqual(
      tables.processing_attempt_lot.map((row) => row.state),
      ['released', 'failed', 'active'],
    )
    assert.deepEqual(
      tables.processing_question!.map((row) => row.state),
      ['superseded', 'answered', 'open'],
    )
  })
})
