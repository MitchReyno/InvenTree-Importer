import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { GROUP, fakeLotGroup } from '../../tests/support/fake-lot-group.ts'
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

  test('an actor has one lane, made when first locked', async () => {
    const { pool, tables } = fakeLotGroup({ processing_lane: [] }, [], () => ({ attempt_id: null }))
    const client = await pool.connect()

    assert.deepEqual(await lockLane(client, ACTOR), { attempt_id: null })
    tables.processing_lane![0]!.attempt_id = GROUP.attempt
    assert.deepEqual(await lockLane(client, ACTOR), { attempt_id: GROUP.attempt })

    assert.lengthOf(tables.processing_lane!, 1)
  })
})
