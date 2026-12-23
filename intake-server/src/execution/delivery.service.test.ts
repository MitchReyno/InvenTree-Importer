import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { fakeExecutor, RUN } from '#test/support/fake-executor.ts'
import { deliverStockCommand } from './delivery.service.ts'

/** A scheduler that keeps what it is given, as DBOS's public client reports it back. */
function scheduler() {
  const queued: Record<string, unknown>[] = []
  const client = {
    enqueue: async (options: Record<string, unknown>, ...input: unknown[]) => {
      queued.push({ ...options, input })
    },
    getWorkflow: async (id: string) => {
      const found = queued.find((workflow) => workflow.workflowID === id)
      return found
        ? {
            workflowName: found.workflowName,
            workflowClassName: '',
            workflowConfigName: '',
            queueName: found.queueName,
            applicationVersion: found.appVersion,
            input: found.input,
          }
        : null
    },
  }
  return { client: client as unknown as DBOSClient, queued }
}

/** An approved run whose outbox records an acknowledgement (`updateDeliveryAcked`). */
function approved() {
  const acked: unknown[] = []
  const db = fakeExecutor({
    routes: [
      {
        match: /^update "outbox" set .*"acked_at" = now\(\)/,
        reply: ([commandId]) => {
          acked.push(commandId)
          return [{}]
        },
      },
    ],
  })
  return { ...db, acked }
}

describe('delivery.service', () => {
  test('an approved run is queued once under its own workflow, naming what was approved', async () => {
    const { pool, plan, tables, acked } = approved()
    const { client, queued } = scheduler()

    assert.strictEqual(await deliverStockCommand(pool, client, RUN.commandId), 'acked')

    const { payload_bytes } = tables.command![0]!
    assert.lengthOf(queued, 1)
    assert.deepInclude(queued[0], {
      workflowID: `stock:${RUN.runId}`,
      queueName: 'bench-apply',
      appVersion: plan.build,
    })
    assert.strictEqual(canonical((queued[0]!.input as unknown[])[0]), String(payload_bytes))
    assert.deepEqual(acked, [RUN.commandId])
  })

  test('nothing is queued for a command of no run, or a run whose rows were changed', async () => {
    const { pool, tables, acked } = approved()
    const { client, queued } = scheduler()

    await expect(deliverStockCommand(pool, client, testId('a', 9))).rejects.toThrow(
      'stock_command_authority_missing',
    )
    tables.command![0]!.workflow_id = 'stock:other'
    await expect(deliverStockCommand(pool, client, RUN.commandId)).rejects.toThrow(
      'command_authority_mismatch',
    )
    assert.lengthOf([...queued, ...acked], 0)
  })
})
