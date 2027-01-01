import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { transaction } from '#/db/database.ts'
import { manualFixture } from '#test/support/manual.ts'
import { backendPid, observeBlocked, release } from '#test/support/pg-locks.ts'
import { captureInTransaction, lockCaptureForInputs } from './capture.service.ts'

useSystemClock()

describe('repository', () => {
  const EXACT_REVISION = '9007199254740993'

  test('capture lock keeps exact revisions, permits ordinary reads and blocks a competing update until commit', async () => {
    const fixture = await manualFixture()
    const holder = await fixture.api.pool.connect()
    const waiter = await fixture.db.pool.connect()
    let update: Promise<unknown> | undefined
    try {
      const capture = await fixture.seedCapture()
      await fixture.db.pool.query('UPDATE capture_batch SET revision=$2 WHERE id=$1', [
        capture.batch.id,
        EXACT_REVISION,
      ])
      await holder.query('BEGIN')
      await waiter.query('BEGIN')
      const holderPid = await backendPid(holder)
      const waiterPid = await backendPid(waiter)
      const locked = await lockCaptureForInputs(
        holder,
        fixture.config,
        capture.batch.id,
        EXACT_REVISION,
      )
      assert.strictEqual(locked.snapshot.revision, EXACT_REVISION)

      update = waiter.query('UPDATE capture_batch SET title=$2 WHERE id=$1', [
        capture.batch.id,
        'Competing edit',
      ])
      void update.catch(() => undefined)
      await observeBlocked(fixture.db.pool, waiterPid, holderPid)
      const observed = await transaction(fixture.api.pool, (client) =>
        captureInTransaction(client, fixture.config, capture.batch.id),
      )
      assert.strictEqual(observed.snapshot.revision, EXACT_REVISION)
      assert.strictEqual(observed.snapshot.title, 'Two physical packets')

      await holder.query('COMMIT')
      await update
      await waiter.query('COMMIT')
      const retained = await fixture.db.pool.query(
        'SELECT title,revision FROM capture_batch WHERE id=$1',
        [capture.batch.id],
      )
      assert.strictEqual(retained.rows[0].title, 'Competing edit')
      assert.strictEqual(retained.rows[0].revision, EXACT_REVISION)
    } finally {
      await release(holder)
      await update?.catch(() => undefined)
      await release(waiter)
      await fixture.dispose()
    }
  })

  test('a batch read over a pipelined connection is the one a plain connection reads', async () => {
    const fixture = await manualFixture()
    const plain = new pg.Pool({ connectionString: fixture.db.url, max: 1 })
    try {
      const capture = await fixture.seedCapture()
      const read = (pool: pg.Pool) =>
        transaction(pool, (client) =>
          captureInTransaction(client, fixture.config, capture.batch.id),
        )
      const pipelined = await read(fixture.api.pool)
      assert.strictEqual(pipelined.snapshot.lots.length, capture.batch.lots.length)
      assert.deepEqual(pipelined, await read(plain))
    } finally {
      await plain.end()
      await fixture.dispose()
    }
  })

  test('capture read without locking and refused actor/target/context scopes leave another batch unlocked', async () => {
    const fixture = await manualFixture()
    const reader = await fixture.api.pool.connect()
    const probe = await fixture.db.pool.connect()
    try {
      const capture = await fixture.seedCapture()
      await reader.query('BEGIN')
      await captureInTransaction(reader, fixture.config, capture.batch.id)
      for (const key of ['actorId', 'targetId', 'targetContextId'] as const) {
        await expect(() =>
          captureInTransaction(
            reader,
            { ...fixture.config, [key]: randomUUID() },
            capture.batch.id,
            true,
          ),
        ).rejects.toMatchObject({ code: 'not_found', statusCode: 404 })
      }
      await probe.query('BEGIN')
      const result = await probe.query(
        'SELECT id FROM capture_batch WHERE id=$1 FOR UPDATE NOWAIT',
        [capture.batch.id],
      )
      assert.strictEqual(result.rowCount, 1)
    } finally {
      await release(reader)
      await release(probe)
      await fixture.dispose()
    }
  })

  test('capture input locks subjects in ID order and rollback releases the acquired prefix', async () => {
    const fixture = await manualFixture()
    const middleHolder = await fixture.db.pool.connect()
    const waiter = await fixture.api.pool.connect()
    const probe = await fixture.db.pool.connect()
    let locking: ReturnType<typeof lockCaptureForInputs> | undefined
    try {
      const capture = await fixture.seedCapture()
      const ids = [capture.partId, capture.a.id, capture.b.id].sort()
      await middleHolder.query('BEGIN')
      await middleHolder.query('SELECT id FROM capture_subject WHERE id=$1 FOR UPDATE', [ids[1]])
      await waiter.query('BEGIN')
      const waiterPid = await backendPid(waiter)
      locking = lockCaptureForInputs(waiter, fixture.config, capture.batch.id)
      void locking.catch(() => undefined)
      await observeBlocked(fixture.db.pool, waiterPid, await backendPid(middleHolder))

      await probe.query('BEGIN')
      await expect(() =>
        probe.query('SELECT id FROM capture_subject WHERE id=$1 FOR UPDATE NOWAIT', [ids[0]]),
      ).rejects.toMatchObject({ code: '55P03' })
      await probe.query('ROLLBACK')
      await probe.query('BEGIN')
      assert.strictEqual(
        (
          await probe.query('SELECT id FROM capture_subject WHERE id=$1 FOR UPDATE NOWAIT', [
            ids[2],
          ])
        ).rowCount,
        1,
      )
      await probe.query('ROLLBACK')

      await middleHolder.query('ROLLBACK')
      await locking
      await waiter.query('ROLLBACK')
      await probe.query('BEGIN')
      assert.strictEqual(
        (
          await probe.query(
            'SELECT id FROM capture_subject WHERE batch_id=$1 ORDER BY id FOR UPDATE NOWAIT',
            [capture.batch.id],
          )
        ).rowCount,
        3,
      )
    } finally {
      await release(middleHolder)
      await release(probe)
      await locking?.catch(() => undefined)
      await release(waiter)
      await fixture.dispose()
    }
  })
})
