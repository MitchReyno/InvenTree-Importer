import { randomBytes } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  adminPool,
  dropAbandonedFormedTemplates,
  dropOwnedFormedTemplates,
  FORMED_TEMPLATE_LOCK,
  testAdminUrl,
} from '#test/support/database.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { escapeIdentifier } from 'pg'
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

  test('workers stopping together drop their own sealed databases while the sweep lock is held', async () => {
    const admin = adminPool(testAdminUrl())
    const pidA = 2_100_000_011
    const pidB = 2_100_000_012
    const nameA = `intake_formed_${pidA}_${randomBytes(8).toString('hex')}`
    const nameB = `intake_formed_${pidB}_${randomBytes(8).toString('hex')}`
    const names = [nameA, nameB]
    try {
      await admin.query(`CREATE DATABASE ${escapeIdentifier(nameA)}`)
      await admin.query(`CREATE DATABASE ${escapeIdentifier(nameB)}`)
      const holder = await admin.connect()
      try {
        const locked = await holder.query<{ acquired: boolean }>(
          `SELECT pg_try_advisory_lock(${FORMED_TEMPLATE_LOCK}) AS acquired`,
        )
        assert.equal(locked.rows[0].acquired, true)
        await dropAbandonedFormedTemplates(pidA, new Set())
        const blocked = await holder.query<{ datname: string }>(
          'SELECT datname FROM pg_database WHERE datname = $1 OR datname = $2 ORDER BY datname',
          names,
        )
        assert.deepEqual(
          blocked.rows.map((row) => row.datname),
          [...names].sort(),
        )
        await Promise.all([dropOwnedFormedTemplates(pidA), dropOwnedFormedTemplates(pidB)])
        const left = await holder.query<{ datname: string }>(
          'SELECT datname FROM pg_database WHERE datname = $1 OR datname = $2',
          names,
        )
        assert.deepEqual(left.rows, [])
      } finally {
        await holder
          .query(`SELECT pg_advisory_unlock(${FORMED_TEMPLATE_LOCK})`)
          .catch(() => undefined)
        holder.release()
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(nameA)}`).catch(() => undefined)
      await admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(nameB)}`).catch(() => undefined)
      await admin.end()
    }
  })
})
