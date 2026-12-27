import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { ManualIssueDto, ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { driftMemory } from '#/processing/match/drift-memory.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { systemClock } from '#/time/clock.ts'
import { devMock } from '#test/support/dev-mock.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import type { manualFixture } from '#test/support/manual.ts'
import { readRun } from '#test/support/manual-dispatch.ts'
import { appliedRound, sendFiles } from '#test/support/record-files-pass.ts'
import { confirmImages, crops, seedOriginal } from '#test/support/stage-images.ts'
import { observe, selectDatasheet } from '#test/support/stage-preparation.ts'

useSystemClock()

describe('mock-catalogue', () => {
  type Fixture = Awaited<ReturnType<typeof manualFixture>>
  type Prepared =
    | { status: 'prepared'; preparation: ManualPreviewDto }
    | { status: 'blocked'; issues: ManualIssueDto[] }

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
    const { fixture } = await devMock(t)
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
    const { fixture, startAgain } = await devMock(t)
    const first = await lotOnTheMocksPart(fixture)
    const [partImage, stockImage] = await crops(fixture, first.batchId, first.lotId, 2)
    await confirmImages(fixture, first.batchId, first.lotId, partImage!, [stockImage!])
    await approveAndApply(fixture, await first.prepare())
    await startAgain()
    const second = await lotOnTheMocksPart(fixture)
    assert.deepEqual(codes(await second.prepare()), ['stock_image_required'])
  })

  test('a lot that needs new records is added with them, its details and its record of the round', async (t) => {
    const { fixture, catalogue } = await devMock(t)
    const offered = async (model: 'supplier' | 'location') =>
      (await catalogue.candidates(model)).candidates.map(({ name }) => name).sort()
    assert.deepEqual(await offered('supplier'), ['Company 602', 'Company 603'])
    assert.deepEqual(await offered('location'), ['Location 43', 'Location 48'])
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id

    const components = await observe(fixture, batchId, 'category', '81')
    const template = await observe(fixture, batchId, 'parameter_template', '201')
    const drafts = {
      category: { name: 'Memory', parent: components },
      parameter_template: { name: 'Grade', units: null, choices: [], checkbox: false },
      manufacturer: { name: 'Acme' },
    }
    const named = (kind: string) => ({ draft_id: randomUUID(), kind })
    const refs = {
      category: named('category'),
      parameter_template: named('parameter_template'),
      manufacturer: named('manufacturer'),
    }
    const links = [
      { ref: named('category_parameter'), template: refs.parameter_template, value: 'Military' },
      { ref: named('category_parameter'), template, value: '10 kΩ' },
    ]
    await capture.edit({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [
        ...Object.entries(refs).map(([kind, ref]) => ({
          ...ref,
          value: drafts[kind as keyof typeof drafts],
        })),
        ...links.map((link) => ({
          ...link.ref,
          value: { category: refs.category, template: link.template },
        })),
      ],
    } as never)
    const supplier = await observe(fixture, batchId, 'company', '602')
    await capture.edit({
      kind: 'part',
      id: capture.partId,
      choice: {
        mode: 'create',
        spec: {
          name: 'NMC27C256',
          category: refs.category,
          parameters: links.map((link) => ({
            template: link.template,
            category_mapping: link.ref,
            value: link.value,
          })),
          manufacturer: { company: refs.manufacturer, mpn: 'NMC27C256Q' },
          supplier: { company: supplier, sku: 'SKU-1' },
          tags: ['eprom'],
        },
      },
    } as never)
    const set = (value: unknown) => ({ mode: 'set', value })
    const inherit = { mode: 'inherit' }
    const details = {
      batch: set('2419'),
      packaging: set({ kind: 'Tube', seal: 'sealed' }),
      tags: set(['surplus']),
      notes: set('Bent lead'),
      price: set({ amount: '0', currency: 'AUD' }),
    }
    const base = Object.fromEntries(Object.keys(details).map((name) => [name, inherit]))
    await capture.edit({
      kind: 'lot',
      id: capture.a.id,
      stock: { ...details, base },
    } as never)
    await settleMatch(fixture)
    const [partImage, stockImage] = await crops(fixture, batchId, capture.a.id, 2)
    await confirmImages(fixture, batchId, capture.a.id, partImage!, [stockImage!])
    await selectDatasheet(
      fixture,
      batchId,
      capture.a.id,
      await seedOriginal(fixture, batchId, 'application/pdf'),
    )

    const { runId } = await appliedRound(fixture, { capture })
    const run = await readRun(fixture, runId)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run))
    assert.deepEqual(
      run.supported_effects!.map(({ kind, certainty }) => [kind, certainty]).sort(),
      [
        ['create_category', 'confirmed'],
        ['create_category_link', 'confirmed'],
        ['create_category_link', 'confirmed'],
        ['create_manufacturer', 'confirmed'],
        ['create_part', 'confirmed'],
        ['create_stock', 'confirmed'],
        ['create_template', 'confirmed'],
        ['link_stock_barcode', 'confirmed'],
        ['manufacturer', 'confirmed'],
        ['manufacturer_datasheet', 'confirmed'],
        ['parameter', 'confirmed'],
        ['parameter', 'confirmed'],
        ['part_attachment', 'confirmed'],
        ['part_image', 'confirmed'],
        ['stock_attachment', 'confirmed'],
        ['stock_note', 'confirmed'],
        ['stock_tags', 'confirmed'],
        ['supplier', 'confirmed'],
      ],
    )

    assert.isTrue(await sendFiles(fixture))
    const files = (await readRun(fixture, runId)).record_files!
    assert.deepInclude(files, { state: 'ended', ended: 'done', attached: files.total })
    // The Part, its manufacturer part, its supplier part and the stock item.
    assert.isAtLeast(files.total, 4)
  })
})
