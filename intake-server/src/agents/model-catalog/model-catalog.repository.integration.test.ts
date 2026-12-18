import { assert, describe, test } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { transaction } from '#/db/database.ts'
import {
  lockCatalogGenerationSeq,
  selectCatalogRefreshRequest,
  updateCatalogGeneration,
  updateCatalogNotListed,
  updateCatalogRead,
  updateCatalogReadEnded,
  upsertCatalogReading,
} from './model-catalog.repository.ts'

useSystemClock()

describe('model-catalog.repository', () => {
  const key = [
    '50000000-0000-4000-8000-000000000005',
    'a0000000-0000-4000-8000-00000000000a',
    '60000000-0000-4000-8000-000000000006',
    'claude',
    'subscription',
  ]
  const at = new Date('2026-11-25T22:12:00.000Z')
  const models = JSON.stringify([
    {
      id: 'claude-opus-5-5',
      name: 'Opus 5.5',
      older: false,
      default: true,
      efforts: [],
      default_effort: null,
      usable: null,
    },
  ])

  async function migrated(t: TestHooks) {
    const db = await isolatedDatabase()
    testCleanup(t).after(() => db.dispose())

    return db.pool
  }

  type Pool = Awaited<ReturnType<typeof migrated>>

  async function stored(pool: Pool) {
    const read = await pool.query<{
      refresh_seq: string
      generation_seq: string
      stale_sign_in: boolean
      requested: boolean
      reading: boolean
      failure: string | null
      listed: boolean
      sign_in_generation: string | null
      latest_generation: string | null
    }>(
      `SELECT refresh_seq, generation_seq, stale_sign_in, failure, sign_in_generation,
          latest_generation, refresh_requested_at IS NOT NULL AS requested,
          reading_since IS NOT NULL AS reading, models IS NOT NULL AS listed
        FROM agent_model_catalog`,
    )
    assert.strictEqual(read.rowCount, 1)

    return read.rows[0]
  }

  async function request(pool: Pool) {
    const answer = await selectCatalogRefreshRequest(pool, key)

    return answer.rows[0].stale
  }

  /** A sign-in change as the worker's observation writes it: marked, requested, both counters up. */
  function observeChange(pool: Pool, generation: string) {
    return transaction(pool, (client) =>
      updateCatalogGeneration(client, key, generation, true, at, 1, 1),
    )
  }

  test('a request creates an unmarked row, and a later one counts up and leaves a mark as it is', async (t) => {
    const pool = await migrated(t)

    assert.strictEqual(await request(pool), false)
    assert.include(await stored(pool), { refresh_seq: '1', stale_sign_in: false, requested: true })

    await observeChange(pool, 'rev-b')
    assert.strictEqual(await request(pool), true)
    assert.include(await stored(pool), { refresh_seq: '3', stale_sign_in: true, requested: true })
  })

  test('a read starts from the row counters, which the lock reads again', async (t) => {
    const pool = await migrated(t)
    await request(pool)

    const started = await upsertCatalogReading(pool, key, at, 'host')
    assert.deepEqual(started.rows, [{ refresh_seq: '1', generation_seq: '0' }])
    assert.strictEqual((await stored(pool)).reading, true)

    await observeChange(pool, 'rev-b')
    const locked = await transaction(pool, (client) => lockCatalogGenerationSeq(client, key))
    assert.deepEqual(locked.rows, [{ generation_seq: '1' }])
  })

  test('a list is stored under its generation with the mark it is given, and answers its own request only', async (t) => {
    const pool = await migrated(t)
    await request(pool)
    await upsertCatalogReading(pool, key, at, 'host')
    await observeChange(pool, 'rev-b')

    // Read under another sign-in than the row's latest: nothing is stored.
    const refused = await transaction(pool, (client) =>
      updateCatalogRead(client, key, '1', models, '2.1.319', 'cli', 'host', at, 'rev-a', false),
    )
    assert.strictEqual(refused.rowCount, 0)
    assert.include(await stored(pool), { listed: false, stale_sign_in: true, reading: true })

    // The request the observation added came after this read started, so it stays.
    const kept = await transaction(pool, (client) =>
      updateCatalogRead(client, key, '1', models, '2.1.319', 'cli', 'host', at, 'rev-b', false),
    )
    assert.strictEqual(kept.rowCount, 1)
    assert.include(await stored(pool), {
      listed: true,
      stale_sign_in: false,
      reading: false,
      requested: true,
      sign_in_generation: 'rev-b',
      failure: null,
    })

    const answered = await transaction(pool, (client) =>
      updateCatalogRead(client, key, '2', models, null, 'api', 'host', at, 'rev-b', false),
    )
    assert.strictEqual(answered.rowCount, 1)
    assert.strictEqual((await stored(pool)).requested, false)
  })

  test('a provider that lists nothing is recorded under the same generation rule and keeps the list', async (t) => {
    const pool = await migrated(t)
    await request(pool)
    await observeChange(pool, 'rev-a')
    await transaction(pool, (client) =>
      updateCatalogRead(client, key, '1', models, null, 'cli', 'vm', at, 'rev-a', false),
    )

    const refused = await transaction(pool, (client) =>
      updateCatalogNotListed(client, key, '1', at, 'vm', 'rev-b', 'not_listed'),
    )
    assert.strictEqual(refused.rowCount, 0)
    assert.strictEqual((await stored(pool)).failure, null)

    const recorded = await transaction(pool, (client) =>
      updateCatalogNotListed(client, key, '1', at, 'vm', 'rev-a', 'not_listed'),
    )
    assert.strictEqual(recorded.rowCount, 1)
    assert.include(await stored(pool), {
      failure: 'not_listed',
      listed: true,
      latest_generation: 'rev-a',
    })
  })

  test('a read that ends with nothing stored sets the mark it is given and answers its own request only', async (t) => {
    const pool = await migrated(t)
    await request(pool)
    await upsertCatalogReading(pool, key, at, 'vm')
    await observeChange(pool, 'rev-b')

    await updateCatalogReadEnded(pool, key, '1', false)
    assert.include(await stored(pool), { stale_sign_in: false, reading: false, requested: true })

    await updateCatalogReadEnded(pool, key, '2', true)
    assert.include(await stored(pool), { stale_sign_in: true, requested: false })
  })
})
