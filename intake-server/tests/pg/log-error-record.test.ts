import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { recordingLog } from '#/events/log.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import { isolatedDatabase } from '../support/database.ts'

class LotWriteFailed extends IntakeError {
  readonly code = 'lot_write_failed'
}

test('a real duplicate key, wrapped in our error, logs the pg detail as its cause', async (t) => {
  const db = await isolatedDatabase({ migrate: false })
  t.after(() => db.dispose())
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
  const log = recordingLog()
  log.write('match_scan_failed', { error: caught })

  const recorded = log.records[0]!.error as ErrorRecord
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
