import { assert, describe, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { testId } from '@invimport/contracts/testing'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import {
  selectWaitingBatches,
  updateMatch,
  updateMatchAsked,
  upsertMatchSearching,
} from './match.repository.ts'

useSystemClock()

const STATES = { settled: ['clear', 'decided'], asking: ['question', 'unavailable'] } as const

describe('selectWaitingBatches', () => {
  type Fixture = Awaited<ReturnType<typeof manualFixture>>

  async function seeded(t: TestContext) {
    const fixture = await manualFixture({ processing: true })
    testCleanup(t).after(() => fixture.dispose())
    return fixture
  }

  /** A batch whose packet A has a Match row; its other lot has none. */
  async function matched(fixture: Fixture) {
    const capture = await fixture.seedCapture()
    const lotId = capture.a.id
    await search(fixture, lotId, capture.batch.id)
    return { batchId: capture.batch.id, lotId }
  }

  /** Requests a lot's search, its first or a later one. */
  function search(fixture: Fixture, lotId: string, batchId: string) {
    return transaction(fixture.api.pool, (client) =>
      upsertMatchSearching(
        client,
        lotId,
        batchId,
        Buffer.from('{}'),
        '1',
        Buffer.alloc(32),
        1,
        'searching',
        ['research', 'images'],
      ),
    )
  }

  function clear(fixture: Fixture, lotId: string) {
    return transaction(fixture.api.pool, (client) =>
      updateMatch(client, { state: 'clear', settledGeneration: 1n, waits: [] }, lotId, new Date()),
    )
  }

  function waiting(
    fixture: Fixture,
    {
      scope = {},
      open = null,
      limit = 10,
    }: { scope?: object; open?: string | null; limit?: number } = {},
  ) {
    return transaction(fixture.api.pool, (client) =>
      selectWaitingBatches(client, { ...fixture.config, ...scope }, STATES, open, limit),
    )
  }

  test('finds a batch while a lot’s search is unsettled, and again when it is searched anew', async (t) => {
    const fixture = await seeded(t)
    const { batchId, lotId } = await matched(fixture)
    const found = [{ batch_id: batchId, asks: false }]
    assert.deepEqual(await waiting(fixture), found)

    await clear(fixture, lotId)
    assert.deepEqual(await waiting(fixture), [])

    // Check again keeps the settled state until the new search settles.
    await search(fixture, lotId, batchId)
    assert.deepEqual(await waiting(fixture), found)
  })

  test('puts a batch that asks the operator before others, within the limit', async (t) => {
    const fixture = await seeded(t)
    const batches = [await matched(fixture), await matched(fixture), await matched(fixture)].sort(
      (left, right) => left.batchId.localeCompare(right.batchId),
    )
    const asking = batches[2]
    await transaction(fixture.api.pool, (client) =>
      updateMatchAsked(client, asking.lotId, '1', '1', testId('9', 1), 'question', [
        'research',
        'images',
      ]),
    )

    assert.deepEqual(await waiting(fixture, { limit: 2 }), [
      { batch_id: asking.batchId, asks: true },
      { batch_id: batches[0].batchId, asks: false },
    ])
  })

  test('leaves out the open batch, another scope’s, a retired lot’s and an archived one', async (t) => {
    const fixture = await seeded(t)
    const { batchId, lotId } = await matched(fixture)
    assert.deepEqual(await waiting(fixture, { open: batchId }), [])
    assert.deepEqual(await waiting(fixture, { scope: { actorId: testId('9', 2) } }), [])

    const archive = (archived: boolean) =>
      fixture.api.pool.query('UPDATE capture_batch SET archived=$2 WHERE id=$1', [
        batchId,
        archived,
      ])
    await archive(true)
    assert.deepEqual(await waiting(fixture), [])
    await archive(false)
    assert.strictEqual((await waiting(fixture)).length, 1)

    await fixture.api.pool.query(
      `INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id) VALUES ($1,$2,1,$3)`,
      [batchId, lotId, fixture.config.actorId],
    )
    assert.deepEqual(await waiting(fixture), [])
  })
})
