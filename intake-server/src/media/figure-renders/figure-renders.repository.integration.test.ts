import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { useSystemClock, withClock } from '#test/support/clocks.ts'
import { publishedFieldFigure, temporaryStore } from '#test/support/field-figures.ts'
import { mediaRole } from '#test/support/question-figures.ts'
import { transaction } from '#/db/database.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { systemClock } from '#/time/clock.ts'
import { sweepFigureRenders } from './figure-renders.service.ts'
import { selectProposalFigureRender } from './figure-renders.repository.ts'

useSystemClock()

describe('proposal figure renders', () => {
  test('a field-question figure’s render is read by record, field and index within its batch, and the sweep keeps it', async (t) => {
    const { batch, proposalId } = await publishedFieldFigure(t)
    const { fixture, batchId } = batch
    const read = (figure: { field: string; index: number }, batch = batchId) =>
      transaction(fixture.api.pool, async (client) => {
        await prepareMediaTransaction(client)
        return (await selectProposalFigureRender(client, batch, { proposalId, ...figure }, 'view'))
          .rows
      })
    assert.deepEqual(await read({ field: 'quantity', index: 1 }), [
      { removed: false, state: 'queued', digest: null },
    ])
    assert.deepEqual(await read({ field: 'packaging', index: 1 }), [])
    assert.deepEqual(await read({ field: 'quantity', index: 2 }), [])
    assert.deepEqual(await read({ field: 'quantity', index: 1 }, randomUUID()), [])

    // A day on, a view no stored record showed would be deleted; this one is still shown.
    const store = await temporaryStore(t, fixture.db.pool)
    const media = await mediaRole(fixture)
    const swept = await withClock(
      { ...systemClock, wallNow: () => new Date(Date.now() + 25 * 60 * 60 * 1000) },
      () => sweepFigureRenders(media.pool, store, fixture.config),
    ).finally(() => media.close())
    assert.strictEqual(swept.deleted, 0)
    assert.deepEqual(await read({ field: 'quantity', index: 1 }), [
      { removed: false, state: 'queued', digest: null },
    ])
  })
})
