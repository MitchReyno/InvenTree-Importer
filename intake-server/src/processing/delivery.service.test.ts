import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { dispatchProcessingCommands } from './delivery.service.ts'
import { sessionHandlerVersion } from './sessions/session-policy.ts'

const [FIRST, SECOND] = [testId('4', 1), testId('4', 2)]
const config = {
  actorId: testId('a', 1),
  targetId: testId('b', 4),
  targetContextId: testId('b', 5),
} as ProcessingConfig

/** Queued commands and the scheduler that takes them; `down` once it can't be reached. */
function world(pending: string[]) {
  const state = { down: false, committed: 0 }
  const acked: unknown[] = []
  const enqueued: { id: string; committed: number }[] = []
  const payload = Buffer.from('{}')
  const { pool, queries } = fakePool([
    {
      match: 'COMMIT',
      reply: () => {
        state.committed += 1
        return []
      },
    },
    { match: /^(BEGIN|ROLLBACK|SET LOCAL)/, reply: () => [] },
    // `selectDispatchableCommands`
    { match: 'from "processing_attempt"', reply: () => pending.map((id) => [id]) },
    // `selectCommandById`, in the table's column order
    {
      match: 'from "command"',
      reply: ([id]) => [
        [
          id,
          config.actorId,
          config.targetId,
          config.targetContextId,
          'processing',
          sessionHandlerVersion,
          `workflow-${String(id)}`,
          'processing',
          payload,
          sha256(payload),
          '2026-01-01 00:00:00+00',
        ],
      ],
    },
    { match: /^select .*from "outbox"/, reply: () => [[null]] },
    {
      match: 'update "outbox"',
      reply: (values) => {
        acked.push(values.at(-1))
        return { rows: [], rowCount: 1 }
      },
    },
  ])
  const scheduler = {
    enqueue: async ({ workflowID }: { workflowID: string }) => {
      if (state.down) {
        throw new Error('scheduler_down')
      }
      enqueued.push({ id: workflowID, committed: state.committed })
    },
    getWorkflow: async (id: string) =>
      enqueued.some((sent) => sent.id === id)
        ? {
            applicationVersion: sessionHandlerVersion,
            workflowName: 'intakeCommand',
            workflowClassName: '',
            workflowConfigName: '',
            queueName: 'processing',
            input: [{}],
          }
        : null,
  } as unknown as DBOSClient
  return {
    state,
    acked,
    enqueued,
    queries,
    run: () => dispatchProcessingCommands(pool, scheduler, config),
  }
}

describe('delivery.service', () => {
  test('each queued command of the account is delivered in order, after the read ends', async () => {
    const { acked, enqueued, queries, run } = world([FIRST, SECOND])

    assert.strictEqual(await run(), 2)

    assert.deepEqual(enqueued, [
      { id: `workflow-${FIRST}`, committed: 1 },
      { id: `workflow-${SECOND}`, committed: 1 },
    ])
    assert.deepEqual(acked, [FIRST, SECOND])
    const read = queries.find(({ text }) => text.includes('from "processing_attempt"'))!
    assert.includeMembers(
      [...read.values],
      [config.actorId, config.targetId, config.targetContextId, sessionHandlerVersion, 10],
    )
  })

  test('with none queued nothing is sent', async () => {
    const { enqueued, run } = world([])

    assert.strictEqual(await run(), 0)
    assert.deepEqual(enqueued, [])
  })

  test('a command the scheduler never took stays unacknowledged', async () => {
    const { acked, run, state } = world([FIRST, SECOND])
    state.down = true

    await expect(run()).rejects.toThrow('scheduler_down')

    assert.deepEqual(acked, [])
  })
})
