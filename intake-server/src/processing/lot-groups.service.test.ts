import { useSystemClock } from '#test/support/clocks.ts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { attempt, fakeLotGroup, GROUP, LOTS, membership } from '#test/support/fake-lot-group.ts'
import {
  attemptMembers,
  endGroupMembership,
  groupHolding,
  holdInGroups,
  lotGroupOf,
  lotGroupOfLineage,
  sessionLineageFor,
} from './lot-groups.service.ts'

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]

async function world() {
  const fake = fakeLotGroup()
  const client = await fake.pool.connect()
  const group = (await lotGroupOf(client, GROUP.attempt))!
  return { ...fake, client, group }
}

useSystemClock()

describe('lot-groups.service', () => {
  test('a group is found by its attempt, its lineage or a lot it holds', async () => {
    const { client, group } = await world()

    assert.deepEqual(group, {
      attemptId: GROUP.attempt,
      lineageId: GROUP.lineage,
      stage: 'research',
      lotsPerSession: 3,
    })
    assert.deepEqual(await lotGroupOfLineage(client, GROUP.lineage), group)
    assert.deepEqual(await groupHolding(client, SECOND.job), group)
    assert.isUndefined(await lotGroupOf(client, testId('a', 9)))
    assert.isUndefined(await lotGroupOfLineage(client, SECOND.job))
  })

  test('a lot’s work is on its group’s lineage only while the group holds it', async () => {
    const { client, group } = await world()
    assert.strictEqual(await sessionLineageFor(client, SECOND.job), GROUP.lineage)

    await endGroupMembership(client, group, SECOND.job, 'released')

    assert.isUndefined(await groupHolding(client, SECOND.job))
    assert.strictEqual(await sessionLineageFor(client, SECOND.job), SECOND.job)
  })

  test('its lots are listed anchor first, those that left only on request', async () => {
    const { client, group, tables } = await world()
    Object.assign(tables.processing_attempt![0]!, { job_id: SECOND.job, input_id: SECOND.input })
    await endGroupMembership(client, group, THIRD.job, 'finished')

    const lots = async (options?: { all: boolean }) =>
      (await attemptMembers(client, GROUP.attempt, options)).map(({ lotId, state }) => [
        lotId,
        state,
      ])

    const active = [
      [SECOND.lot, 'active'],
      [FIRST.lot, 'active'],
    ]
    assert.deepEqual(await lots(), active)
    assert.deepEqual(await lots({ all: true }), [...active, [THIRD.lot, 'finished']])
  })

  describe('a lot that leaves', () => {
    const question = (n: number, change: object = {}) => ({
      id: testId('5', n),
      job_id: SECOND.job,
      attempt_id: GROUP.attempt,
      state: 'open',
      revision: '1',
      ...change,
    })

    test('has only its own open questions there closed', async () => {
      const { client, group, tables } = await world()
      const earlier = testId('a', 9)
      tables.processing_attempt!.push(attempt(earlier, SECOND.job, { state: 'superseded' }))
      tables.processing_attempt_lot!.push({
        ...membership(earlier, SECOND.job, SECOND.input),
        state: 'released',
        ended_at: 'now',
      })
      tables.processing_question!.push(
        question(1),
        question(2, { state: 'answered' }),
        question(3, { job_id: FIRST.job }),
        question(4, { attempt_id: earlier }),
      )

      const left = await endGroupMembership(client, group, SECOND.job, 'cancelled')

      assert.deepEqual(left, { peers: true, ended: true })
      assert.deepEqual(
        tables.processing_question!.map((row) => [row.state, row.revision]),
        [
          ['superseded', '2'],
          ['answered', '1'],
          ['open', '1'],
          ['open', '1'],
        ],
      )
    })

    test('is told of on the group’s own lineage, with why it left', async () => {
      for (const [why, said, reason] of [
        ['finished', 'finished', 'Match skips this stage'],
        ['released', 'released', 'The lot left this session'],
        ['cancelled', 'cancelled', 'The operator cancelled'],
        ['failed', 'cancelled', 'The operator cancelled'],
      ] as const) {
        const { client, group, told } = await world()

        await endGroupMembership(client, group, SECOND.job, why)

        const [notice] = told()
        assert.strictEqual(notice!.lineage, GROUP.lineage)
        assert.strictEqual(notice!.brief_revision, '7')
        assert.include(notice!.reason, reason)
        assert.deepEqual(notice!.changes, [{ kind: 'lot_left', lot_id: SECOND.lot, why: said }])
      }
    })

    test('is not told of twice, to nobody, or when the caller says not to', async () => {
      const { client, group, told } = await world()

      await endGroupMembership(client, group, FIRST.job, 'released', { tell: false })
      assert.deepEqual(told(), [])

      await endGroupMembership(client, group, SECOND.job, 'released')
      const again = await endGroupMembership(client, group, SECOND.job, 'released')
      assert.deepEqual(again, { peers: true, ended: false })
      assert.lengthOf(told(), 1)

      const last = await endGroupMembership(client, group, THIRD.job, 'released')
      assert.deepEqual(last, { peers: false, ended: true })
      assert.lengthOf(told(), 1)
    })
  })

  describe('a Match hold', () => {
    const QUESTION = testId('5', 1)

    test('is told once to the group holding the lot', async () => {
      const { client, told } = await world()

      await holdInGroups(client, SECOND.lot, QUESTION)
      await holdInGroups(client, SECOND.lot, QUESTION)

      assert.deepEqual(
        told().map(({ lineage, changes }) => [lineage, changes]),
        [[GROUP.lineage, [{ kind: 'match_hold', lot_id: SECOND.lot }]]],
      )
    })

    test('is told to nobody when no group holds it, or its batch is archived', async () => {
      const { client, group, tables, told } = await world()
      tables.capture_batch![0]!.archived = true
      await holdInGroups(client, SECOND.lot, QUESTION)

      tables.capture_batch![0]!.archived = false
      await endGroupMembership(client, group, SECOND.job, 'released', { tell: false })
      await holdInGroups(client, SECOND.lot, QUESTION)

      assert.deepEqual(told(), [])
    })
  })
})
