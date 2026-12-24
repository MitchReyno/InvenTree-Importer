import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import {
  insertLotFlag,
  selectOpenFlags,
  selectSameFlag,
  updateFlagResolved,
  updateFlagWithdrawn,
} from './lot-flags.repository.ts'

useSystemClock()

describe('stored flags', () => {
  test('the table keeps one row a lineage and content, and only a reasoned resolution of a problem', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const lot = await batch.lot('led 0603 red')
    const content = {
      batchId,
      lotId: lot.id,
      jobId: batch.leadJob,
      kind: 'problem' as const,
      fields: ['quantity' as const],
      text: 'Too many.',
    }
    const asRunner = <T>(work: Parameters<typeof transaction<T>>[1]) =>
      transaction(fixture.runner.pool, work)
    const store = async () => {
      const id = randomUUID()
      await asRunner((client) =>
        insertLotFlag(client, { ...content, id, attemptId: batch.leadAttempt, state: 'open' }),
      )
      return id
    }
    const failure = (work: Promise<unknown>) =>
      work.then(
        () => undefined,
        (error: unknown) => (error as { code?: string }).code,
      )

    const first = await store()
    assert.strictEqual(await failure(store()), '23505', 'the same flag was stored twice')
    await asRunner((client) => updateFlagWithdrawn(client, first, 'withdrawn'))
    const second = await store()
    const same = await asRunner((client) => selectSameFlag(client, content))
    assert.deepEqual(
      same.rows.map((row) => row.id),
      [second],
    )

    const resolve = (pool: typeof fixture.api.pool, reason: string | null) =>
      transaction(pool, (client) =>
        updateFlagResolved(client, second, 'resolved', fixture.config.actorId, reason),
      )
    // The session's role can't name a resolver, and the operator's can't leave out the reason.
    assert.strictEqual(await failure(resolve(fixture.runner.pool, 'Done.')), '42501')
    assert.strictEqual(await failure(resolve(fixture.api.pool, null)), '23514')
    const open = () => transaction(fixture.api.pool, (client) => selectOpenFlags(client, batchId))
    assert.lengthOf((await open()).rows, 1)
    assert.strictEqual((await resolve(fixture.api.pool, 'Done.')).rowCount, 1)
    assert.isEmpty((await open()).rows)
    // A closed flag is never closed again.
    assert.strictEqual((await resolve(fixture.api.pool, 'Again.')).rowCount, 0)
  })
})
