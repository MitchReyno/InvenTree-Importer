import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { publishedFieldFigure } from '#test/support/field-figures.ts'
import { transaction } from '#/db/database.ts'
import { insertProposalFigure, selectBatchProposalFigures } from './proposals.repository.ts'

useSystemClock()

describe('proposal figures', () => {
  test('a batch’s field-question figures read with their render state and page, and stay as written', async (t) => {
    const { batch, proposalId, reel } = await publishedFieldFigure(t)
    const { fixture, batchId } = batch
    const read = (id: string) =>
      transaction(fixture.api.pool, (client) => selectBatchProposalFigures(client, id))
    const rows = await read(batchId)
    assert.strictEqual(rows.rows.length, 1)
    const [row] = rows.rows
    assert.deepEqual(
      [row.proposal_id, row.field, row.figure_index, row.render_state, row.removed, row.document],
      [proposalId, 'quantity', 1, 'queued', false, false],
    )
    assert.ok(row.page_width > 0 && row.page_height > 0)
    assert.deepEqual((await read(randomUUID())).rows, [])

    const stored = await fixture.db.pool.query<{ recipe_digest: NonSharedBuffer; page: number }>(
      'SELECT recipe_digest, page FROM processing_proposal_figure WHERE proposal_id=$1',
      [proposalId],
    )
    const again = {
      proposalId,
      field: 'quantity',
      index: 1,
      batchId,
      versionId: reel.source.version_id,
      page: stored.rows[0].page,
      recipeDigest: stored.rows[0].recipe_digest,
    }
    // One row per record, field and index; a version outside the batch is refused.
    await expect(
      transaction(fixture.db.pool, (client) => insertProposalFigure(client, again)),
    ).rejects.toMatchObject({ code: '23505' })
    await expect(
      transaction(fixture.db.pool, (client) =>
        insertProposalFigure(client, { ...again, index: 2, batchId: randomUUID() }),
      ),
    ).rejects.toMatchObject({ code: '23503' })
    await expect(
      fixture.db.pool.query('UPDATE processing_proposal_figure SET page=2 WHERE proposal_id=$1', [
        proposalId,
      ]),
    ).rejects.toThrow()
  })
})
