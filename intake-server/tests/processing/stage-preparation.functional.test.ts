import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { ManualPreviewDto, ManualRunDto, PreparationTreeDto } from '@invimport/contracts'
import { executeManualDispatch } from '#/review/runner/runner.service.ts'
import { decided, plan, res0144, stageFixture } from '#test/support/stage-preparation.ts'
import { confirmImages, crops } from '#test/support/stage-images.ts'
import { prepared } from '#test/support/batch-routes.ts'
import type { ManualFixture } from '#test/support/manual.ts'

useSystemClock()

describe('stage-preparation', () => {
  type Fixture = ManualFixture

  async function approveAndRun(fixture: Fixture, preview: ManualPreviewDto) {
    const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    })
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    const runId = approved.value.run_id as string
    const before = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const started = await fixture.http(`/runs/${runId}/start`, {
      expected_run_revision: before.revision,
    })
    assert.strictEqual(started.status, 200, JSON.stringify(started.value))
    const command = (
      await fixture.db.pool.query(
        'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
        [runId],
      )
    ).rows[0]
    await executeManualDispatch(
      fixture.runner.pool,
      fixture.runnerConfig,
      command.workflow_id,
      JSON.parse(command.payload_bytes.toString('utf8')),
    )
    const read = await fixture.http(`/runs/${runId}`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as ManualRunDto
  }

  /** What Changes › Ready to add shows of the preparation, read over HTTP. */
  async function treeOf(fixture: Fixture, preview: ManualPreviewDto) {
    const read = await fixture.http(`/preparations/${preview.id}/tree`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as PreparationTreeDto
  }

  test('an entire add-stock run sets the Part image, then adds the stock with both stock photos attached', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const [part, first, second] = await crops(fixture, batchId, a, 3)
    await confirmImages(fixture, batchId, a, part, [first, second])
    const preview = await prepared(fixture, batchId, [a])
    const stored = await plan(fixture, preview)
    assert.strictEqual(stored.version, 'bench-effects-plan/5')
    assert.deepEqual(
      stored.partImages.map((image) => [image.part, image.version.versionId]),
      [['144', part]],
    )
    assert.deepEqual(
      stored.attachments.map((item) => item.versionId).sort(),
      [first, second].sort(),
    )
    assert.strictEqual(preview.effects[0].part_id, '144')
    // Ready to add shows the Part image as an update to RES-0144, and both stock photos.
    const tree = await treeOf(fixture, preview)
    assert.strictEqual(tree.complete, true)
    const shown = (tree.nodes ?? []).filter(
      (node) => node.kind === 'attachment' || node.key === 'part:pk:144',
    )
    assert.deepEqual(
      shown.map((node) => [node.kind, node.state, node.parent_key]),
      [
        ['part', 'update', null],
        ['attachment', 'new', `stock:${a}`],
        ['attachment', 'new', `stock:${a}`],
        ['attachment', 'new', 'part:pk:144'],
      ],
    )
    assert.strictEqual(shown[0].changes?.[0].field, 'Image')
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run))
    const writes = (await fixture.fake.records())
      .filter((record) => record.method !== 'GET')
      .map((record) => `${record.method} ${record.path}`)
    assert.deepEqual(writes, [
      'PATCH /api/part/144/',
      'POST /api/barcode/',
      'POST /api/stock/',
      'POST /api/barcode/link/',
      'POST /api/barcode/',
      'POST /api/attachment/',
      'POST /api/attachment/',
    ])
    const photos = run.supported_effects!.filter((effect) => effect.kind === 'stock_attachment')
    assert.deepEqual(
      photos.map((photo) => photo.certainty),
      ['confirmed', 'confirmed'],
    )
  })
})
