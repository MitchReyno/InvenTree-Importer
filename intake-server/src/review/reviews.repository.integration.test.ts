import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import { strictJson } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { insertReview, selectBatchReviews, selectSubjectReviews } from './reviews.repository.ts'

useSystemClock()

describe('retained reviews', () => {
  /** The most bytes the row and the reader of its facts at apply both take. */
  const CAPACITY = 262144

  function facts(size: number) {
    const bytes = Buffer.from(`{"facts":{"text":"${'x'.repeat(size - 21)}"}}`)
    assert.strictEqual(bytes.length, size)
    return bytes
  }

  test('a review larger than a full batch snapshot is kept, and one byte over the limit is refused', async () => {
    const db = await isolatedDatabase()
    try {
      const { actor, target, context } = await seedAuthority(db.pool)
      const [batchId, sourceId, streamId, lotId] = Array.from({ length: 4 }, () => randomUUID())
      await transaction(db.pool, async (client) => {
        await client.query('INSERT INTO ui_stream(id,stream_key) VALUES($1,$2)', [
          streamId,
          `review-${batchId}`,
        ])
        await client.query(
          'INSERT INTO capture_source(id,namespace_key,created_by) VALUES($1,$2,$3)',
          [sourceId, `native_batch:${sourceId}`, actor],
        )
        await client.query(
          `INSERT INTO capture_batch(id,source_id,actor_id,target_id,target_context_id,stream_id,title)
           VALUES($1,$2,$3,$4,$5,$6,'Capacity')`,
          [batchId, sourceId, actor, target, context, streamId],
        )
        await client.query(
          "INSERT INTO capture_subject(batch_id,id,kind,label) VALUES($1,$2,'lot','Lot')",
          [batchId, lotId],
        )
        await client.query(
          'INSERT INTO capture_lot(batch_id,id,source_id,contribution_key) VALUES($1,$2,$3,$4)',
          [batchId, lotId, sourceId, randomUUID()],
        )
      })
      const insert = (bytes: Buffer) =>
        transaction(db.pool, (client) =>
          insertReview(
            client,
            randomUUID(),
            batchId,
            { subjectId: lotId, bytes, digest: sha256(bytes) },
            { actorId: actor },
          ),
        )
      const full = facts(CAPACITY)

      await insert(full)
      await expect(insert(facts(CAPACITY + 1))).rejects.toMatchObject({ code: '23514' })

      const [kept] = await transaction(db.pool, (client) =>
        selectSubjectReviews(client, batchId, { subjectId: lotId }),
      )
      assert.ok(kept.dependency_bytes.equals(full))
      assert.doesNotThrow(() => strictJson(kept.dependency_bytes.toString('utf8')))
      const all = await transaction(db.pool, (client) => selectBatchReviews(client, batchId))
      assert.deepEqual(
        all.map((row) => [row.subjectId, row.dependencyBytes.length]),
        [[lotId, CAPACITY]],
      )
    } finally {
      await db.dispose()
    }
  })
})
