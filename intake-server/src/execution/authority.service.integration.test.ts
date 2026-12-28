import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { manualFixture } from '#test/support/manual.ts'
import { transaction } from '#/db/database.ts'
import { retainOriginalSource } from '#/execution/authority.service.ts'

useSystemClock()

describe('retaining an original source', () => {
  test('a source conflict preserves its original binding', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      const source = {
        targetId: fixture.config.targetId,
        sourceId: capture.batch.source_id,
        originalSourceKey: capture.batch.source_id,
      }
      await transaction(fixture.db.pool, (client) => retainOriginalSource(client, source))
      await expect(() =>
        transaction(fixture.db.pool, (client) =>
          retainOriginalSource(client, { ...source, originalSourceKey: randomUUID() }),
        ),
      ).rejects.toThrow(/original_source_binding_conflict/)
      const retained = await fixture.db.pool.query(
        'SELECT original_key FROM executor_source WHERE target_id=$1 AND source_id=$2',
        [source.targetId, source.sourceId],
      )
      assert.strictEqual(retained.rows[0].original_key, source.originalSourceKey)
    } finally {
      await fixture.dispose()
    }
  })
})
