import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { executorFixture } from '#test/support/executor.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { startApply } from '#/execution/supervisor.ts'

useSystemClock()

describe('executor', () => {
  test(
    'a supervised child sends each contribution once, whatever restarts, later rounds or deletions follow',
    { timeout: 30000 },
    async () => {
      const f = await executorFixture()
      try {
        const [line] = f.plan.operations
        const run = await f.reserve()
        const child = await startApply({
          databaseUrl: f.db.url,
          gateRoot: f.root,
          runId: run.runId,
          profile: f.profile,
        })
        assert.deepEqual((await child.completed).confirmedStockIds, ['7101'])
        const sent = await f.creates()
        assert.deepEqual(
          sent.map(({ body }) => JSON.parse(body.toString())),
          [{ location: '43', part: '29', quantity: '1.00001' }],
        )
        const requests = (await f.fake.records()).length
        await f.restartFake()
        assert.strictEqual((await f.fake.items())[0].pk, '7101')
        assert.strictEqual((await f.apply(run.runId)).state, 'settled_complete')
        assert.lengthOf(await f.fake.records(), requests)

        // Another contribution of the source is its own line, not a repeat of the first.
        const second = await f.reserve(f.reservation(f.planned([f.line()]).plan))
        assert.deepEqual((await f.apply(second.runId)).confirmedStockIds, ['7102'])
        await f.fake.deleteItem('7101')

        const [alias, original] = [randomUUID(), randomUUID()]
        for (const [source, key] of [
          [alias, f.plan.originalSourceKey],
          [randomUUID(), original],
        ]) {
          await f.db.pool.query('INSERT INTO executor_source VALUES ($1,$2,$3)', [
            f.plan.targetId,
            source,
            key,
          ])
          const again = f.planned(
            [{ ...line!, barcode: contributionBarcode(key!, line!.contributionKey) }],
            { sourceId: source, originalSourceKey: key },
          )
          await expect(f.reserve(f.reservation(again.plan))).rejects.toThrow(
            /original_contribution_already_approved/,
          )
        }
        assert.deepEqual(
          (await f.fake.items()).map((row) => row.pk),
          ['7102'],
        )
        assert.lengthOf(await f.creates(), 2)
        await expect(f.recover(run.runId)).rejects.toThrow(/effect_create_not_recoverable/)
      } finally {
        await f.dispose()
      }
    },
  )
})
