import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DBOS, DBOSClient } from '@dbos-inc/dbos-sdk'
import { strictJson } from '@invimport/contracts/json'
import { executorFixture } from '#test/support/executor.ts'
import { commitAckProxy } from '#test/fixtures/commit-ack-proxy.ts'
import { database } from '#/db/database.ts'
import { executorTransaction as transaction } from '#/execution/transaction.ts'
import {
  cancelRun,
  reserveApprovedStock,
  selectRecovery,
  snapshot,
} from '#/execution/authority.service.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { executeRun } from '#/execution/apply.service.ts'
import { WriterConnection } from '#/execution/ownership.service.ts'
import { deliverStockCommand } from '#/execution/delivery.service.ts'

useSystemClock()

describe('executor-dbos', () => {
  test(
    'bounded stock outbox uses actual DBOS public full-payload adoption; scheduler ACK grants zero physical writes',
    { timeout: 30000 },
    async () => {
      const f = await executorFixture()
      let scheduler: DBOSClient | undefined
      try {
        await DBOS.migrate(f.db.url)
        scheduler = await DBOSClient.create({
          systemDatabaseUrl: f.db.url,
          systemDatabasePoolSize: 2,
        })
        const run = await f.reserve()
        assert.strictEqual(await deliverStockCommand(f.db.pool, scheduler, run.commandId), 'acked')
        assert.strictEqual(await deliverStockCommand(f.db.pool, scheduler, run.commandId), 'acked')
        const command = (
          await f.db.pool.query('SELECT * FROM command WHERE id=$1', [run.commandId])
        ).rows[0]
        assert.deepEqual((await scheduler.getWorkflow(command.workflow_id))?.input, [
          strictJson(command.payload_bytes.toString('utf8')),
        ])
        assert.strictEqual((await f.fake.records()).length, 0)
        assert.strictEqual(
          (await f.db.pool.query('SELECT count(*) FROM executor_intent')).rows[0].count,
          '0',
        )
        await expect(deliverStockCommand(f.db.pool, scheduler, randomUUID())).rejects.toThrow(
          /stock_command_authority_missing/,
        )
        // A genuine command and scheduler identity with a changed payload may not be adopted.
        await transaction(f.db.pool, (client) => cancelRun(client, run.runId, f.authority.actor))
        assert.strictEqual((await f.apply(run.runId)).state, 'settled_incomplete')
        // Different retained original contribution, not a new namespace for the old operation.
        const contributionKey = randomUUID()
        const next = await f.reserve(
          f.reservation({
            ...f.plan,
            operations: [
              {
                ...f.plan.operations[0],
                operationKey: randomUUID(),
                contributionKey,
                barcode: contributionBarcode(f.plan.originalSourceKey, contributionKey),
              },
            ],
          }),
        )
        const changed = (
          await f.db.pool.query('SELECT * FROM command WHERE id=$1', [next.commandId])
        ).rows[0]
        await scheduler.enqueue(
          {
            workflowID: changed.workflow_id,
            workflowName: 'intakeCommand',
            queueName: 'bench-apply',
            appVersion: f.plan.build,
          },
          { runId: next.runId, approvalId: next.approvalId, planDigest: 'changed' },
        )
        assert.strictEqual(
          await deliverStockCommand(f.db.pool, scheduler, next.commandId),
          'conflict',
        )
        assert.strictEqual(
          (
            await f.db.pool.query('SELECT conflict_code FROM outbox WHERE command_id=$1', [
              next.commandId,
            ])
          ).rows[0].conflict_code,
          'payload_conflict',
        )
        assert.strictEqual((await f.fake.records()).length, 0)
      } finally {
        await scheduler?.destroy()
        await f.dispose()
      }
    },
  )

  test(
    'REAL PG TCP lost approval COMMIT ACK adopts original run; lost intent COMMIT ACK produces zero POSTs and unknown',
    { timeout: 30000 },
    async () => {
      const f = await executorFixture(),
        proxy = await commitAckProxy(f.db.url),
        proxied = database(proxy.url)
      const writer = new WriterConnection(f.db.url)
      let claim: Awaited<ReturnType<typeof f.gate.claim>> | undefined
      try {
        const input = f.reservation()
        proxy.dropNextCommit()
        await expect(
          transaction(proxied.pool, (client) => reserveApprovedStock(client, input)),
        ).rejects.toThrow(/Connection terminated/)
        assert.strictEqual(proxy.losses, 1)
        assert.strictEqual(
          (await f.db.pool.query('SELECT count(*) FROM executor_approval')).rows[0].count,
          '1',
        )
        const adopted = await f.reserve(input)
        assert.strictEqual(adopted.runId, input.runId)
        claim = await f.gate.claim()
        await writer.acquire(f.plan.deploymentId)
        await expect(
          executeRun(
            {
              pool: proxied.pool,
              writer,
              gate: f.gate,
              claimToken: claim.token,
              profile: f.profile,
              stopped: () => false,
              checkpoint: async (phase, kind) => {
                if (phase === 'before_authorize' && kind === 'create_stock') proxy.dropNextCommit()
              },
            },
            input.runId,
          ),
        ).rejects.toThrow(/Connection terminated/)
        assert.strictEqual(proxy.losses, 2)
        assert.strictEqual(
          (await f.fake.records()).filter((row) => row.method === 'POST').length,
          0,
        )
        assert.strictEqual((await snapshot(f.db.pool, input.runId)).state, 'recovery_required')
        assert.strictEqual(
          (await f.db.pool.query("SELECT count(*) FROM executor_intent WHERE kind='create_stock'"))
            .rows[0].count,
          '1',
        )
        await expect(
          transaction(f.db.pool, (client) =>
            selectRecovery(
              client,
              input.runId,
              f.plan.operations[0].operationKey,
              f.authority.actor,
            ),
          ),
        ).rejects.toThrow(/create_not_recoverable/)
      } finally {
        await writer.close()
        await claim?.releaseAfterReap()
        await proxied.close()
        await proxy.close()
        await f.dispose()
      }
    },
  )
})
