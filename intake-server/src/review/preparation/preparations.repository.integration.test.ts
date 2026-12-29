import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import type { ManualPreviewDto } from '@invimport/contracts'
import { decodeRecordBasis } from '#/execution/record-files/basis.ts'
import {
  draftLots,
  selectDatasheet,
  settle,
  stageFixture,
} from '#test/support/stage-preparation.ts'
import { confirmImages, crops } from '#test/support/stage-images.ts'
import { snapshotOf, prepared } from '#test/support/batch-routes.ts'
import { MAKER } from '#test/support/known-parts.ts'
import type { ManualFixture } from '#test/support/manual.ts'

useSystemClock()

const DESCRIPTION = 'Thick film resistor'

describe('preparations.repository', () => {
  /** A `/5` lot whose new Part the operator described, ready to prepare. */
  async function describedLot(t: TestContext) {
    const stage = await stageFixture(t, {}, 'fifth')
    const maker = { pk: Number(MAKER), name: 'Yageo', is_manufacturer: true, is_supplier: false }
    await stage.fake.seedCatalogue({ companies: [maker] })
    const { batchId, capture, lots } = await draftLots(stage)
    const [a] = lots
    const part = capture.batch.parts.find(({ id }) => id === capture.partId)!
    assert(part.choice.mode === 'create')
    const spec = { ...part.choice.spec, description: DESCRIPTION }
    await capture.edit({ kind: 'part', id: part.id, choice: { mode: 'create', spec } })
    await settle(stage)
    await confirmImages(stage, batchId, a!, null, await crops(stage, batchId, a!, 1))
    await selectDatasheet(stage, batchId, a!, 'declined')
    return { stage, batchId, lotId: a! }
  }

  async function keptBasis(stage: ManualFixture, preview: ManualPreviewDto) {
    const { rows } = await stage.db.pool.query(
      `SELECT plan_bytes, basis_bytes FROM manual_preparation
       JOIN manual_preparation_record_basis ON preparation_id = id WHERE id = $1`,
      [preview.id],
    )
    const plan = JSON.parse(rows[0].plan_bytes.toString('utf8'))
    return decodeRecordBasis(rows[0].basis_bytes, plan.recordFiles.basisDigest)
  }

  const approve = (stage: ManualFixture, preview: ManualPreviewDto) =>
    stage.http(`/preparations/${preview.id}/approvals`, {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    })

  test('a preparation keeps the basis its plan names, and approving it reads that one again', async (t) => {
    const { stage, batchId, lotId } = await describedLot(t)
    const preview = await prepared(stage, batchId, [lotId])
    const basis = await keptBasis(stage, preview)
    const description = Object.values(basis.values)
      .flat()
      .find((value) => value.field === 'description')

    assert.deepEqual(description, { field: 'description', given_by: 'operator' })
    assert.strictEqual(basis.batch.name, (await snapshotOf(stage, batchId)).title)
    const approved = await approve(stage, preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })
})
