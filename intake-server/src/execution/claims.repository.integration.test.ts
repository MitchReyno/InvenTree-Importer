import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import { selectLotClaims } from './claims.repository.ts'

useSystemClock()

describe('claims.repository', () => {
  test('the database keeps one first claim on a lot, and one that follows each', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { pool } = f.fixture.db
    const { targetId } = f.input({})
    const first = await f.reserve({ operations: [f.stock('a')] })
    await f.apply(first.runId)
    const other = await f.reserve({ operations: [f.stock('b')] })
    /** The other run's claim on the first's lot, as a race past the services' checks would write it. */
    const claim = async (replaces: string | null) => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          `INSERT INTO executor_operation(run_id, operation_key, target_id, original_key,
             contribution_key, request_bytes, request_digest, replaces_run_id)
           SELECT $2, operation_key, target_id, original_key, contribution_key, request_bytes,
             request_digest, $3
           FROM executor_operation WHERE run_id = $1`,
          [first.runId, other.runId, replaces],
        )
        return 'claimed'
      } catch (error) {
        return (error as { constraint?: string }).constraint
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    }

    assert.strictEqual(await claim(null), 'executor_operation_replaces_key')
    assert.strictEqual(await claim(randomUUID()), 'executor_operation_replaces_fkey')
    assert.strictEqual(await claim(first.runId), 'claimed')

    const claims = await selectLotClaims(pool, targetId, [f.capture.a.contribution_key])
    assert.deepEqual(
      claims.map((row) => [row.runId, row.replacesRunId]),
      [[first.runId, null]],
    )
    assert.isEmpty(await selectLotClaims(pool, targetId, [randomUUID()]))
  })
})
