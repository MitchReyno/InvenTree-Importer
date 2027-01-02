import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  adminPool,
  dropAbandonedFormedTemplates,
  dropOwnedFormedTemplates,
  FORMED_TEMPLATE_LOCK,
  FORMED_TEMPLATE_PREFIX,
  testAdminUrl,
} from '#test/support/database.ts'
import { clock } from '#/time/clock.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { escapeIdentifier, type PoolClient } from 'pg'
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
    const pidOther = 2_100_000_013
    const nameA = `${FORMED_TEMPLATE_PREFIX}${pidA}_${randomBytes(8).toString('hex')}`
    const nameB = `${FORMED_TEMPLATE_PREFIX}${pidB}_${randomBytes(8).toString('hex')}`
    const nameOther = `${FORMED_TEMPLATE_PREFIX}${pidOther}_${randomBytes(8).toString('hex')}`
    const names = [nameA, nameB, nameOther]
    const holder = await admin.connect()
    try {
      await holdFormedSweepLock(holder)
      for (const name of names) {
        await holder.query(`CREATE DATABASE ${escapeIdentifier(name)}`)
      }
      await dropAbandonedFormedTemplates(pidA, new Set())
      const blocked = await formedNames(holder, names)
      assert.deepEqual(blocked, [...names].sort())
      await Promise.all([dropOwnedFormedTemplates(pidA), dropOwnedFormedTemplates(pidB)])
      assert.deepEqual(await formedNames(holder, names), [nameOther])
    } finally {
      for (const name of names) {
        await holder
          .query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)}`)
          .catch(() => undefined)
      }
      await holder
        .query(`SELECT pg_advisory_unlock(${FORMED_TEMPLATE_LOCK})`)
        .catch(() => undefined)
      holder.release()
      await admin.end()
    }
  })

  test('cleanup leaves the databases of another process space, whose process ids it cannot check', async () => {
    const admin = adminPool(testAdminUrl())
    const goneProcess = 2_100_000_014
    const suffix = randomBytes(8).toString('hex')
    const own = `${FORMED_TEMPLATE_PREFIX}${goneProcess}_${suffix}`
    const elsewhere = `intake_formed_b000000000000_${goneProcess}_${suffix}`
    const names = [own, elsewhere]
    const session = await admin.connect()
    try {
      for (const name of names) {
        await session.query(`CREATE DATABASE ${escapeIdentifier(name)}`)
      }
      // A pass that finds the lock taken by another run does nothing, so try until one gets it.
      const deadline = clock.now() + SWEEP_LOCK_WAIT_MS
      for (;;) {
        await dropAbandonedFormedTemplates(process.pid, new Set())
        if (!(await formedNames(session, [own])).length || clock.now() >= deadline) {
          break
        }
        await sleep(100)
      }
      assert.deepEqual(await formedNames(session, names), [elsewhere])
    } finally {
      for (const name of names) {
        await session
          .query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)}`)
          .catch(() => undefined)
      }
      session.release()
      await admin.end()
    }
  })
})

const SWEEP_LOCK_WAIT_MS = 10_000

async function holdFormedSweepLock(holder: PoolClient) {
  const deadline = clock.now() + SWEEP_LOCK_WAIT_MS
  for (;;) {
    const locked = await holder.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(${FORMED_TEMPLATE_LOCK}) AS acquired`,
    )
    if (locked.rows[0].acquired) {
      return
    }
    if (clock.now() >= deadline) {
      throw new Error('formed_template_lock_busy')
    }
    await sleep(100)
  }
}

async function formedNames(holder: PoolClient, names: string[]) {
  const found = await holder.query<{ datname: string }>(
    'SELECT datname FROM pg_database WHERE datname = ANY($1::text[]) ORDER BY datname',
    [names],
  )
  return found.rows.map((row) => row.datname)
}
