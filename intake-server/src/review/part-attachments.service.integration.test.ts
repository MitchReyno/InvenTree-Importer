import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { MAX_PART_FILES, type ManualWorkspaceDto } from '@invimport/contracts'
import { MAX_PLAN_PARTS } from '#/execution/effects/effects-plan.ts'
import { existingPartBatch } from '#test/support/existing-part-batch.ts'
import { confirmImages, crops, seedOriginal, seedPages } from '#test/support/stage-images.ts'
import {
  draftLots,
  selectDatasheet,
  settle,
  stageFixture,
} from '#test/support/stage-preparation.ts'
import { observe, prepared } from '#test/support/batch-routes.ts'
import { MAKER } from '#test/support/known-parts.ts'

useSystemClock()

describe('part-attachments.service', () => {
  test('a file an earlier run uploaded is read, then used again or refused, never sent twice', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, batchId, a, b, prepared, plan, codes } = batch
    const { pool } = fixture.db
    const book = await seedOriginal(fixture, batchId, 'application/pdf')
    const pages = await seedPages(fixture, batchId, book)
    await selectDatasheet(fixture, batchId, a, pages)
    const first = await prepared()
    assert.isNull((await plan(first)).partAttachments[0]!.prior)
    await batch.apply(first)
    const uploads = async () =>
      (
        await pool.query(
          "SELECT pk, comment FROM fake_attachment WHERE model_type = 'part' AND bytes IS NOT NULL",
        )
      ).rows
    const [upload] = await uploads()

    await batch.decide(b)
    const comment = (value: string) =>
      pool.query('UPDATE fake_attachment SET comment = $2 WHERE pk = $1', [upload.pk, value])
    await comment('Datasheet')
    assert.deepEqual(await codes([b]), ['known_attachment_changed'])
    await comment(upload.comment)

    const later = await prepared([b])
    const { prior } = (await plan(later)).partAttachments[0]!
    assert.strictEqual(prior!.pk, String(upload.pk))
    const { result } = await batch.apply(later)
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.lengthOf(await uploads(), 1)
  })

  test('as many new Parts as one preparation takes each get cut pages and their document', async (t) => {
    const stage = await stageFixture(t)
    const { capture, batchId, lots } = await draftLots(stage, MAX_PLAN_PARTS - 2)
    const category = await observe(stage, batchId, 'category', '81')
    const company = await observe(stage, batchId, 'company', MAKER)
    // The first lot keeps the Part they share, and each other lot moves to one of its own.
    for (const [index, id] of lots.slice(1).entries()) {
      const label = `NH555${index}`
      await capture.edit({ kind: 'add_part', label })
      const part = capture.batch.parts.find((item) => item.label === label)!
      const spec = { name: label, category, parameters: [], supplier: null, tags: [] }
      await capture.edit({
        kind: 'part',
        id: part.id,
        choice: { mode: 'create', spec: { ...spec, manufacturer: { company, mpn: label } } },
      })
      await capture.edit({ kind: 'lot', id, part_subject_id: part.id })
    }
    await settle(stage)
    const book = await seedOriginal(stage, batchId, 'application/pdf')
    const pages = await seedPages(stage, batchId, book)
    for (const lot of lots) {
      await confirmImages(stage, batchId, lot, null, await crops(stage, batchId, lot, 1))
      await selectDatasheet(stage, batchId, lot, pages)
    }

    const preview = await prepared(stage, batchId, lots)
    assert.lengthOf(preview.part_attachments!, MAX_PLAN_PARTS * MAX_PART_FILES)
    const approved = await stage.http(`/preparations/${preview.id}/approvals`, {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    })
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    const read = await stage.http(`/batches/${batchId}/manual`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    const [run] = (read.value as ManualWorkspaceDto).runs
    assert.deepEqual(run!.part_attachments, preview.part_attachments)
  })
})
