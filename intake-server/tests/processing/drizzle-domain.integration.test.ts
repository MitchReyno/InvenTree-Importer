import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { processingFixture } from '#test/support/processing.ts'
import { manualFixture } from '#test/support/manual.ts'
import { transaction } from '#/db/database.ts'
import { retainOriginalSource } from '#/execution/authority.service.ts'
import { verifyBytes } from '#/db/authority.ts'

useSystemClock()

describe('drizzle-domain', () => {
  const EXACT_REVISION = '9007199254740993'
  const NEXT_REVISION = '9007199254740994'
  const REOPENED_REVISION = '9007199254740995'

  test('a restarted job increments its revision exactly above the safe integer range', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const start = async () => {
        const response = await fixture.http(
          `/batches/${capture.batch.id}/processing`,
          {
            schema_version: 'bench-intake-processing/1',
            expected_capture_revision: capture.batch.revision,
            subject_ids: [capture.packetA.id],
            stages: ['research'],
          },
          randomUUID(),
        )
        assert.strictEqual(response.status, 202)
        const snapshot = await fixture.http(`/batches/${capture.batch.id}/processing`)
        assert.strictEqual(snapshot.status, 200)
        return (snapshot.value as ProcessingSnapshotDto).jobs[0]
      }
      const first = await start()
      await fixture.db.pool.query('UPDATE processing_job SET revision=$2 WHERE id=$1', [
        first.id,
        EXACT_REVISION,
      ])
      const second = await start()
      assert.strictEqual(second.id, first.id)
      assert.strictEqual(second.revision, NEXT_REVISION)
      assert.notStrictEqual(second.attempt_id, first.attempt_id)
    } finally {
      await fixture.dispose()
    }
  })

  test('source conflict preserves its original binding; omitted title and explicit false keep exact capture history and JSON selections', async () => {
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
      await fixture.db.pool.query('UPDATE capture_batch SET revision=$2 WHERE id=$1', [
        capture.batch.id,
        EXACT_REVISION,
      ])
      const archive = {
        expected_revision: EXACT_REVISION,
        change: { kind: 'batch', archived: true },
      }
      const archived = await fixture.http(`/batches/${capture.batch.id}/edits`, archive)
      assert.strictEqual(archived.status, 200)
      assert.strictEqual(archived.value.revision, NEXT_REVISION)
      assert.strictEqual(archived.value.archived, true)
      assert.strictEqual(archived.value.title, capture.batch.title)
      const reopen = {
        expected_revision: NEXT_REVISION,
        change: { kind: 'batch', archived: false },
      }
      const reopened = await fixture.http(`/batches/${capture.batch.id}/edits`, reopen)
      assert.strictEqual(reopened.status, 200)
      assert.strictEqual(reopened.value.revision, REOPENED_REVISION)
      assert.strictEqual(reopened.value.archived, false)
      assert.strictEqual(reopened.value.title, capture.batch.title)
      assert.deepEqual(reopened.value.lots, capture.batch.lots)
      assert.deepEqual(reopened.value.parts, capture.batch.parts)
      const history = await fixture.db.pool.query(
        'SELECT revision,command_bytes,command_digest FROM capture_revision WHERE batch_id=$1 AND revision>=$2 ORDER BY revision',
        [capture.batch.id, NEXT_REVISION],
      )
      assert.deepEqual(
        history.rows.map((row) => row.revision),
        [NEXT_REVISION, REOPENED_REVISION],
      )
      for (const [index, row] of history.rows.entries()) {
        verifyBytes(row.command_bytes, row.command_digest)
        assert.strictEqual(
          row.command_bytes.toString('utf8'),
          canonical(index === 0 ? archive : reopen),
        )
      }
    } finally {
      await fixture.dispose()
    }
  })
})
