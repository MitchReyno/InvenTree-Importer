import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { assert, describe, test } from 'vitest'

useSystemClock()

describe('formed-batch reuse', () => {
  test(
    'a later batch with the same formation is a copy, and an edit stays on the first',
    { timeout: 180_000 },
    async (t) => {
      const note = '16 MHz crystal; LED 0603 red ×500'
      const first = await formedBatch(t, { note })
      const client = await first.fixture.db.pool.connect()
      try {
        await client.query('BEGIN')
        // The note is authority once the lead has sealed it. The role lets this test change the
        // copy's row without a capture edit, which is the write the other database must not see.
        await client.query("SET LOCAL session_replication_role = 'replica'")
        await client.query("UPDATE media_evidence_note SET text = 'changed on the first copy'")
        await client.query('COMMIT')
      } finally {
        client.release()
      }
      const second = await formedBatch(t, { note })

      assert.equal(second.batchId, first.batchId)
      assert.equal(second.leadAttempt, first.leadAttempt)
      assert.notEqual(second.fixture.db.name, first.fixture.db.name)
      assert.notEqual(second.fixture.api.name, first.fixture.api.name)
      assert.notEqual(second.fixture.runner.name, first.fixture.runner.name)
      const notes = await second.fixture.db.pool.query<{ text: string }>(
        'SELECT text FROM media_evidence_note ORDER BY text',
      )
      assert.deepEqual(
        notes.rows.map((row) => row.text),
        [note],
      )
      const read = await second.fixture.http(`/batches/${second.batchId}`)
      assert.equal(read.status, 200)
    },
  )
})
