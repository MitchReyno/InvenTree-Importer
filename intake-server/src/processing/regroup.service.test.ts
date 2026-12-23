import { useSystemClock } from '#test/support/clocks.ts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { attempt, fakeLotGroup, LOTS, membership } from '#test/support/fake-lot-group.ts'
import { lotRegrouped } from './regroup.service.ts'

const [OTHER_LOT, LOT] = [LOTS[0]!, LOTS[1]!]
const [QUEUED, IMAGES] = [testId('a', 8), testId('2', 8)]
const [RELYING, OTHER] = [testId('6', 1), testId('6', 2)]

/** A lot whose Research is queued in a session of its own, with its Images job unclaimed. */
async function world({ visible = true } = {}) {
  const fake = fakeLotGroup({}, [
    { match: "has_table_privilege('public.processing_job'", reply: () => [{ visible }] },
    // `selectProposalsOnObservationSet`: those already stale are left out
    {
      match: 'SELECT p.id FROM public.processing_proposal p',
      reply: ([lot]) =>
        lot === LOT.lot && fake.tables.processing_proposal_stale!.length === 0
          ? [{ id: RELYING }, { id: OTHER }]
          : [],
    },
  ])
  fake.leave(LOT.job, 'released')
  fake.tables.processing_attempt!.push(attempt(QUEUED, LOT.job, { state: 'queued' }))
  fake.tables.processing_attempt_lot!.push(membership(QUEUED, LOT.job, LOT.input))
  fake.tables.agent_session!.push({
    id: testId('f', 2),
    attempt_id: QUEUED,
    session_lineage_id: LOT.job,
    session_state: 'queued',
  })
  const [research] = fake.find('processing_job', { id: LOT.job })
  Object.assign(research!, { current_attempt_id: QUEUED, state: 'queued' })
  fake.tables.processing_job!.push({
    ...research,
    id: IMAGES,
    stage: 'images',
    current_attempt_id: null,
    state: 'unclaimed',
    unclaimed_since: '2026-01-01 00:00:00+00',
  })
  return { ...fake, client: await fake.pool.connect() }
}

useSystemClock()

describe('regroup.service', () => {
  test('what has not started is superseded, and what relied on the lot goes stale', async () => {
    const { client, find, stateOf, tables } = await world()

    const result = await lotRegrouped(client, LOT.lot)

    assert.deepEqual(result, { superseded: [LOT.job], stale: [RELYING, OTHER] })
    assert.strictEqual(stateOf('processing_job', LOT.job), 'superseded')
    assert.strictEqual(stateOf('processing_job', IMAGES), 'superseded')
    assert.strictEqual(stateOf('processing_attempt', QUEUED), 'superseded')
    assert.strictEqual(find('processing_job', { id: OTHER_LOT.job })[0]!.state, 'running')
    assert.deepEqual(
      tables.processing_proposal_stale!.map((row) => [row.proposal_id, row.reason]),
      [
        [RELYING, 'lot_regrouped'],
        [OTHER, 'lot_regrouped'],
      ],
    )
    assert.deepEqual(await lotRegrouped(client, LOT.lot), { superseded: [], stale: [] })
  })

  test('a running session keeps running', async () => {
    const { client, find, stateOf } = await world()
    find('processing_attempt', { id: QUEUED })[0]!.state = 'running'
    find('processing_job', { id: LOT.job })[0]!.state = 'running'
    find('agent_session', { attempt_id: QUEUED })[0]!.session_state = 'running'

    const { superseded } = await lotRegrouped(client, LOT.lot)

    assert.deepEqual(superseded, [])
    assert.strictEqual(stateOf('processing_job', LOT.job), 'running')
    assert.strictEqual(stateOf('processing_attempt', QUEUED), 'running')
  })

  test('without Processing there is nothing to change', async () => {
    const { client, queries } = await world({ visible: false })

    assert.deepEqual(await lotRegrouped(client, LOT.lot), { superseded: [], stale: [] })
    assert.lengthOf(queries, 1)
  })
})
