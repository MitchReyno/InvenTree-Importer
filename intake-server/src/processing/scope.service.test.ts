import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { fakeLotGroup } from '../../tests/support/fake-lot-group.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { commandScope, lockLane } from './scope.service.ts'

const [ACTOR, TARGET, CONTEXT] = [testId('a', 1), testId('b', 4), testId('b', 5)]

describe('scope.service', () => {
  test('a command’s key is scoped to its actor, action, target and resource', () => {
    const config = {
      actorId: ACTOR,
      targetId: TARGET,
      targetContextId: CONTEXT,
    } as ProcessingConfig

    assert.deepEqual(commandScope(config, 'processing_start', 'batch-1', 'key-1'), {
      actorId: ACTOR,
      action: 'processing_start',
      resourceKey: `${TARGET}:${CONTEXT}:batch-1`,
      key: 'key-1',
    })
  })

  test('an actor’s lane is made once, and locked each time', async () => {
    const { pool, queries, tables } = fakeLotGroup({ processing_lane: [] })
    const client = await pool.connect()

    await lockLane(client, ACTOR)
    await lockLane(client, ACTOR)

    assert.deepEqual(tables.processing_lane, [{ actor_id: ACTOR }])
    const locks = queries.filter(({ text }) => text.endsWith(' for update'))
    assert.deepEqual(
      locks.map(({ values }) => values),
      [[ACTOR], [ACTOR]],
    )
  })
})
