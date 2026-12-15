import { useSystemClock } from '#test/support/clocks.ts'
import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { log } from '#/events/log.ts'
import { captureLogs, startLogCapture } from '#test/support/logs.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

describe('log-error-record', () => {
  class LotWriteFailed extends IntakeError {
    readonly code = 'lot_write_failed'
  }

  test('a real duplicate key, wrapped in our error, logs the pg detail as its cause', async (t) => {
    const db = await isolatedDatabase({ migrate: false })
    testCleanup(t).after(() => db.dispose())
    await db.pool.query('CREATE TABLE logged_lots (lot_id text PRIMARY KEY, label text)')
    const insert = () =>
      executeDatabaseQuery(
        queryDatabase(db.pool).execute(
          sql`INSERT INTO logged_lots (lot_id, label) VALUES (${'L-7'}, ${'first'})`,
        ),
      )
    await insert()

    let caught: unknown
    try {
      await insert()
    } catch (error) {
      caught = new LotWriteFailed('lot write failed', { cause: error, context: { lot_id: 'L-7' } })
    }
    const capture = startLogCapture()
    log.warn({ event: 'match_scan_failed', error: caught })
    capture.stop()

    const recorded = capture.records[0]!.error as ErrorRecord
    assert.equal(recorded.type, 'LotWriteFailed')
    assert.equal(recorded.code, 'lot_write_failed')
    assert.deepEqual(recorded.context, { lot_id: 'L-7' })
    const cause = recorded.cause!
    assert.equal(cause.type, 'DatabaseError')
    assert.equal(cause.name, 'error')
    assert.equal(cause.code, '23505')
    assert.equal(cause.constraint, 'logged_lots_pkey')
    assert.equal(cause.table, 'logged_lots')
    assert.equal(cause.detail, 'Key (lot_id)=(L-7) already exists.')
    assert.match(cause.message!, /duplicate key value violates unique constraint/)
  })

  test('a duplicate key in a capture write is logged leading with Capture’s own error', async (t) => {
    const log = captureLogs(t)
    const fixture = await manualFixture()
    testCleanup(t).after(() => fixture.dispose())
    const created = await fixture.http('/batches', {
      title: 'Duplicate revision',
      note: 'boundary',
    })
    assert.equal(created.status, 201)
    const batch = created.value as { id: string; revision: string; actor_id: string }
    // The next edit retains this revision; a row already holding it is a real duplicate key.
    const next = BigInt(batch.revision) + 1n
    const bytes = Buffer.from('{}')
    await fixture.db.pool.query(
      `INSERT INTO public.capture_revision (batch_id, revision, actor_id, command_bytes, command_digest)
     SELECT id, $2, actor_id, $3, $4 FROM public.capture_batch WHERE id=$1`,
      [batch.id, next.toString(), bytes, createHash('sha256').update(bytes).digest()],
    )

    const edited = await fixture.http(`/batches/${batch.id}/edits`, {
      expected_revision: batch.revision,
      change: { kind: 'add_part', label: 'Collides' },
    })

    assert.equal(edited.status, 500)
    const failed = log.records.filter((record) => record.event === 'request_failed')
    assert.equal(failed.length, 1)
    assert.equal(failed[0]!.request_id, (edited.value as { correlation_id: string }).correlation_id)
    const error = failed[0]!.error as ErrorRecord
    assert.equal(error.type, 'CaptureFailed')
    assert.equal(error.code, 'capture_failed')
    assert.deepEqual(error.context, { batch_id: batch.id })
    const cause = error.cause!
    assert.equal(cause.type, 'DatabaseError')
    assert.equal(cause.name, 'error')
    assert.equal(cause.code, '23505')
    assert.match(String(cause.detail), /already exists/)
  })
})
