import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import type { ManualIssueDto, ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { driftMemory } from '#/processing/match/drift-memory.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { systemClock } from '#/time/clock.ts'
import { seedMockCatalogue } from '#test/fixtures/mock-catalogue.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import { manualFixture } from '#test/support/manual.ts'
import { confirmImages, crops } from '#test/support/stage-images.ts'

useSystemClock()

describe('mock-catalogue', () => {
  type Fixture = Awaited<ReturnType<typeof manualFixture>>
  type Prepared =
    | { status: 'prepared'; preparation: ManualPreviewDto }
    | { status: 'blocked'; issues: ManualIssueDto[] }

  /** The deployment and mock `pnpm dev` starts, with Match on, as its sessions have it. */
  async function mockFixture(t: TestHooks) {
    const fixture = await manualFixture({ media: true, fourth: true, match: true })
    testCleanup(t).after(() => fixture.dispose())
    await seedMockCatalogue(fixture.db.pool)
    return fixture
  }

  /** Settles the lots' Match searches, as the API's sweep does. */
  async function settleMatch(fixture: Fixture) {
    const config = fixture.config as unknown as ProcessingConfig
    const { pool } = fixture.api
    await requestDriftedSearches(pool, config, driftMemory(systemClock))
    await settlePendingSearches(pool, config, matchSearch(pool, config, fixture.matchReader))
  }

  /** A fresh batch whose first lot uses the mock's existing Part 29, to review and prepare. */
  async function lotOnTheMocksPart(fixture: Fixture) {
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    await settleMatch(fixture)
    const scope = {
      expected_batch_revision: capture.batch.revision,
      selected_lot_ids: [capture.a.id],
    }
    async function prepare() {
      const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
      assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
      return (await fixture.http(`/batches/${batchId}/preparations`, scope)).value as Prepared
    }
    return { batchId, lotId: capture.a.id, prepare }
  }

  function codes(result: Prepared) {
    assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
    return (result as { issues: ManualIssueDto[] }).issues.map((issue) => issue.code).sort()
  }

  async function approveAndApply(fixture: Fixture, result: Prepared) {
    assert.strictEqual(result.status, 'prepared', JSON.stringify(result))
    const { preparation } = result as { preparation: ManualPreviewDto }
    const approved = await fixture.http(`/preparations/${preparation.id}/approvals`, {
      preparation_id: preparation.id,
      expected_plan_sha256: preparation.plan_sha256,
      expected_review_fingerprint: preparation.review_fingerprint,
      selected_lot_ids: preparation.selected_lot_ids,
      expected_target_revision: preparation.target_revision,
    })
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    const runId = approved.value.run_id as string
    const applied = await applyInProcess(fixture, runId)
    assert.strictEqual(applied.state, 'settled_complete', JSON.stringify(applied))
    const run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    return run.supported_effects!.map((effect) => [effect.kind, effect.certainty]).sort()
  }

  test('a lot on the mock’s Part is prepared and applied, and Match then lists its stock', async (t) => {
    const fixture = await mockFixture(t)
    const { batchId, lotId, prepare } = await lotOnTheMocksPart(fixture)
    // Only the photos the operator confirms in Images are missing.
    assert.deepEqual(codes(await prepare()), ['part_image_required', 'stock_image_required'])
    const [partImage, stockImage] = await crops(fixture, batchId, lotId, 2)
    await confirmImages(fixture, batchId, lotId, partImage!, [stockImage!])
    const listed = async (filter: { part?: string; batch?: string; nsn_tag?: string }) => {
      const page = { limit: 50, offset: 0 }
      return fixture.matchReader.list({ kind: 'list_stock', ...filter, ...page })
    }
    assert.deepInclude(await listed({ part: '29' }), { kind: 'found', rows: [] })

    assert.deepEqual(await approveAndApply(fixture, await prepare()), [
      ['create_stock', 'confirmed'],
      ['link_stock_barcode', 'confirmed'],
      ['part_image', 'confirmed'],
      ['stock_attachment', 'confirmed'],
    ])
    const [item] = await fixture.fake.stocks()
    const found = await listed({ part: '29' })
    assert.strictEqual(found.kind, 'found', JSON.stringify(found))
    assert.deepEqual(
      (found as { rows: unknown[] }).rows,
      [
        {
          pk: String(item.pk),
          part: '29',
          batch: null,
          quantity: '17',
          location: '43',
          part_detail: {
            pk: '29',
            name: 'Existing Part 29',
            IPN: null,
            has_image: true,
            active: true,
          },
        },
      ],
      JSON.stringify(found),
    )
    // The import's stock has no batch code or tags, and is on no other Part.
    for (const other of [{ part: '30' }, { batch: 'B7' }, { nsn_tag: 'nsn:5961-00-123-4567' }]) {
      assert.deepInclude(await listed(other), { rows: [] }, JSON.stringify(other))
    }
  })

  test('starting the mock again keeps the image a run set on its Part', async (t) => {
    const fixture = await mockFixture(t)
    const first = await lotOnTheMocksPart(fixture)
    const [partImage, stockImage] = await crops(fixture, first.batchId, first.lotId, 2)
    await confirmImages(fixture, first.batchId, first.lotId, partImage!, [stockImage!])
    await approveAndApply(fixture, await first.prepare())
    await seedMockCatalogue(fixture.db.pool)
    const second = await lotOnTheMocksPart(fixture)
    assert.deepEqual(codes(await second.prepare()), ['stock_image_required'])
  })
})
