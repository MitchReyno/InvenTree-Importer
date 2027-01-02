import { assert, describe, onTestFinished, test } from 'vitest'
import { migrate } from '#/operations/migrate.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { dispatchRow, readRun, startedDispatch } from '#test/support/manual-dispatch.ts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

describe('dispatches-dbos-took-migration', () => {
  const MIGRATION = '0134_settle_dispatches_dbos_took.sql'

  for (const [delivered, delivery, state, code] of [
    ['acknowledged', 'acked_at=now()', 'interrupted', 'dispatch_refused'],
    ['in conflict', `conflict_code='version_conflict'`, 'interrupted', 'dispatch_refused'],
    ['never taken', 'delivery_attempts=3', 'queued', null],
  ] as const) {
    test(`a queued dispatch whose delivery was ${delivered}`, async () => {
      const fixture = await manualFixture()
      onTestFinished(() => fixture.dispose())
      const { pool } = fixture.db
      const { runId } = await startedDispatch(fixture)
      await pool.query(`UPDATE outbox SET ${delivery}`)
      // The migration only settles rows, so running it again is the same as upgrading to it.
      await pool.query('DELETE FROM schema_migration WHERE name=$1', [MIGRATION])

      await migrate(pool)

      assert.deepEqual(await dispatchRow(fixture, runId), { state, safe_code: code })
      const shown = (await readRun(fixture, runId)).state
      assert.strictEqual(shown, state === 'queued' ? 'queued' : 'recovery_required')
    })
  }

  test('a settled dispatch is left as it was', async () => {
    const fixture = await manualFixture()
    onTestFinished(() => fixture.dispose())
    const { pool } = fixture.db
    const { runId } = await startedDispatch(fixture)
    await pool.query('UPDATE outbox SET acked_at=now()')
    await pool.query(`UPDATE manual_dispatch SET state='finished'`)
    await pool.query('DELETE FROM schema_migration WHERE name=$1', [MIGRATION])

    await migrate(pool)

    assert.deepEqual(await dispatchRow(fixture, runId), { state: 'finished', safe_code: null })
  })
})
