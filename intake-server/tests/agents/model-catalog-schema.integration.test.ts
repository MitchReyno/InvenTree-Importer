import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase } from '#test/support/database.ts'

useSystemClock()

describe('model-catalog-schema', () => {
  test('the refresh function takes the list key alone, and the table keeps no invalidation counter', async (t) => {
    const db = await isolatedDatabase()
    testCleanup(t).after(() => db.dispose())

    const signatures = await db.pool.query<{ arguments: string; result: string }>(
      `SELECT pg_get_function_identity_arguments(p.oid) AS arguments,
          pg_get_function_result(p.oid) AS result
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='request_model_catalog_refresh'`,
    )
    assert.deepEqual(signatures.rows, [
      {
        arguments:
          'p_actor_id uuid, p_target_id uuid, p_target_context_id uuid, p_provider text, p_authentication text',
        result: 'boolean',
      },
    ])

    const columns = await db.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name='agent_model_catalog'
          AND column_name IN ('invalidation_seq','generation_seq','refresh_seq','stale_sign_in')
        ORDER BY column_name`,
    )
    assert.deepEqual(
      columns.rows.map((row) => row.column_name),
      ['generation_seq', 'refresh_seq', 'stale_sign_in'],
    )
  })
})
