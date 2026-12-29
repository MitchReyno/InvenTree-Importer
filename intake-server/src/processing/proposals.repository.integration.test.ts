import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { estimate, publishedFieldFigure } from '#test/support/field-figures.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import {
  insertProposalFigure,
  selectBatchProposalFigures,
  selectDoubtfulBatches,
} from './proposals.repository.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'
import { ledLot, facts } from '#test/support/lead-facts.ts'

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

describe('selectDoubtfulBatches', () => {
  const FIELDS = ['mpn', 'manufacturer', 'quantity', 'date_code']

  test('finds a live batch while a current Examine record leaves a field in doubt', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const find = ({ scope = {}, fields = FIELDS, open = null as string | null } = {}) =>
      transaction(fixture.api.pool, (client) =>
        selectDoubtfulBatches(client, { ...fixture.config, ...scope }, fields, open),
      )
    const publish = async (value: object) => {
      const published = await result(tools(batch).propose(lead, { proposal: value }))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    }
    const identity = (given: object) => ({
      schema_version: 'examine-identity/2',
      subject_id: led.lot.id,
      summary: 'Red LEDs.',
      sources: [led.note],
      relies_on: { fields: ['identity'], sources: led.sources },
      markings: [{ observation_id: led.lot.evidence_observation_ids![0], text: ['LED 0603 red'] }],
      ...given,
    })
    const question = { prompt: 'What does the reel say?', free_text: true }
    const sure = facts(led, { quantity: estimate(led, '50', 'high') }).proposal
    // The lead's own candidate is Low but names no part or maker, so nothing is in doubt.
    assert.deepEqual(await find(), [])

    await publish({ ...sure, quantity: estimate(led, '50', 'low') })
    const { cursor } = await snapshotOf(fixture, batchId)
    assert.deepEqual(await find(), [{ batch_id: batchId, head: cursor.sequence }])
    assert.deepEqual(await find({ fields: ['date_code'] }), [])
    assert.deepEqual(await find({ open: batchId }), [])
    assert.deepEqual(await find({ scope: { actorId: randomUUID() } }), [])
    await edit(fixture, batchId, { kind: 'batch', archived: true })
    assert.deepEqual(await find(), [])
    await edit(fixture, batchId, { kind: 'batch', archived: false })

    // A newer record makes the doubtful one stale.
    await publish(sure)
    assert.deepEqual(await find(), [])
    await publish({ ...sure, date_code: { determined: false, why: 'Torn.', question } })
    assert.lengthOf(await find(), 1)
    await publish(sure)

    const low = { confidence: 'low', sources: [led.reading] }
    const why = { why: 'The label is torn.' }
    for (const doubt of [
      { candidates: [{ mpn: 'LTST-C191KRKT', ...low }], questions: { mpn: question } },
      { candidates: [{ manufacturer: 'Lite-On', ...low }], questions: { manufacturer: question } },
      {
        candidates: [],
        maker: { name: 'Lite-On', method: 'text', ...low },
        questions: { manufacturer: question },
      },
      { candidates: [], undetermined: { mpn: why }, questions: { mpn: question } },
    ]) {
      await publish(identity(doubt))
      assert.lengthOf(await find(), 1, JSON.stringify(doubt))
      await publish(
        identity({ candidates: [{ mpn: 'LTST-C191KRKT', ...low, confidence: 'high' }] }),
      )
      assert.deepEqual(await find(), [], JSON.stringify(doubt))
    }
  })
})
