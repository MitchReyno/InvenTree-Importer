import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { ManualPreviewDto } from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { commitAckProxy } from '#test/fixtures/commit-ack-proxy.ts'
import { database } from '#/db/database.ts'
import { approvePreparation } from '#/review/approve-preparation.service.ts'

useSystemClock()

describe('manual-runner', () => {
  async function prepared(
    fixture: Awaited<ReturnType<typeof manualFixture>>,
    batchId: string,
    revision: string,
    lotId: string,
  ) {
    const input = { expected_batch_revision: revision, selected_lot_ids: [lotId] }
    assert.strictEqual((await fixture.http(`/batches/${batchId}/reviews`, input)).status, 200)
    const result = await fixture.http(`/batches/${batchId}/preparations`, input)
    assert.strictEqual(result.value.status, 'prepared', JSON.stringify(result.value))
    return result.value.preparation as ManualPreviewDto
  }
  function approval(preview: ManualPreviewDto) {
    return {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    }
  }

  test(
    'real lost domain approval COMMIT ACK recalls exact original authority after mutable edit; no replacement allocation',
    { timeout: 30000 },
    async () => {
      const fixture = await manualFixture()
      const proxy = await commitAckProxy(fixture.api.url)
      const proxied = database(proxy.url)
      try {
        const capture = await fixture.seedCapture()
        const preview = await prepared(
          fixture,
          capture.batch.id,
          capture.batch.revision,
          capture.a.id,
        )
        const key = randomUUID()
        proxy.dropNextCommit()
        await expect(
          approvePreparation(proxied.pool, fixture.config, key, approval(preview)),
        ).rejects.toThrow(/Connection terminated/)
        assert.strictEqual(proxy.losses, 1)
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM manual_approval')).rows[0].n,
          1,
        )
        await capture.edit({
          kind: 'lot',
          id: capture.a.id,
          label: 'Changed after committed approval',
        })
        const adopted = await fixture.http(
          `/preparations/${preview.id}/approvals`,
          approval(preview),
          key,
        )
        assert.strictEqual(adopted.status, 200, JSON.stringify(adopted.value))
        const replay = await fixture.http(
          `/preparations/${preview.id}/approvals`,
          approval(preview),
        )
        assert.deepEqual(replay.value, adopted.value)
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
          1,
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
          0,
        )
      } finally {
        await proxied.close()
        await proxy.close()
        await fixture.dispose()
      }
    },
  )
})
