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
import { answer, selectDatasheet, settle } from '#test/support/stage-preparation.ts'
import { snapshotOf, matchOf, observe, prepare } from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'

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
    const offered = async (model: 'supplier' | 'location' | 'category') =>
      (await catalogue.candidates(model)).candidates.map(({ name }) => name).sort()
    assert.deepEqual(await offered('supplier'), ['Company 602', 'Company 603'])
    assert.deepEqual(await offered('location'), ['Location 43', 'Location 48'])
    const before = await offered('category')
    assert.lengthOf(before, 2)
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id

    const components = await observe(fixture, batchId, 'category', '81')
    const template = await observe(fixture, batchId, 'parameter_template', '201')
    const drafts = {
      category: { name: 'Memory', parent: components },
      parameter_template: { name: 'Supply voltage', units: 'V', choices: [], checkbox: false },
      manufacturer: { name: 'Acme' },
    }
    const named = (kind: string) => ({ draft_id: randomUUID(), kind })
    const refs = {
      category: named('category'),
      parameter_template: named('parameter_template'),
      manufacturer: named('manufacturer'),
    }
    const links = [
      { ref: named('category_parameter'), template: refs.parameter_template, value: '3.3 V' },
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

    // Review says of nothing here that this deployment can't add it.
    const read = await fixture.http(`/batches/${batchId}/records`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    const unapplied = (read.value as { records: object[] }).records.flatMap((record) =>
      Object.keys(record).filter((key) => key.endsWith('_unapplied')),
    )
    assert.deepEqual(unapplied, [])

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

    // The next batch's pickers offer the new category, and the batch takes it.
    assert.deepEqual(await offered('category'), [...before, 'Memory'].sort())
    const found = await catalogue.search('category', 'memory')
    assert.lengthOf(found.results, 1)
    const placed = { name: 'Memory', path: 'Resistors/Memory', parent_pk: '81', structural: false }
    assert.deepInclude(found.results[0], placed)
    const next = await fixture.seedCapture()
    const picked = await fixture.http(`/batches/${next.batch.id}/observations`, {
      model: 'category',
      pk: found.results[0]!.pk,
    })
    assert.strictEqual(picked.status, 201, JSON.stringify(picked.value))
    assert.deepInclude(picked.value, { label: 'Memory', path: 'Resistors/Memory' })

    assert.isTrue(await sendFiles(fixture))
    const files = (await readRun(fixture, runId)).record_files!
    assert.deepInclude(files, { state: 'ended', ended: 'done', attached: files.total })
    // The Part, its manufacturer part, its supplier part and the stock item.
    assert.isAtLeast(files.total, 4)
  })

  test('the Part a round made is found again, and the next round changes what it has', async (t) => {
    const { fixture } = await devMock(t)
    /** A batch whose first lot is a new Part from the mock's records, with its files. */
    const lotOfNewPart = async () => {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const company = await observe(fixture, batchId, 'company', '601')
      await capture.edit({
        kind: 'part',
        id: capture.partId,
        choice: {
          mode: 'create',
          spec: {
            name: MPN,
            category: await observe(fixture, batchId, 'category', '81'),
            parameters: [
              {
                template: await observe(fixture, batchId, 'parameter_template', '201'),
                category_mapping: await observe(fixture, batchId, 'category_parameter', '301'),
                value: '10 kΩ',
              },
            ],
            manufacturer: { company, mpn: MPN },
            supplier: null,
            tags: [],
          },
        },
      } as never)
      await settle(fixture)
      const [partImage, stockImage] = await crops(fixture, batchId, capture.a.id, 2)
      return {
        capture,
        batchId,
        lotId: capture.a.id,
        partImage: partImage!,
        stockImage: stockImage!,
      }
    }
    const first = await lotOfNewPart()
    await confirmImages(fixture, first.batchId, first.lotId, first.partImage, [first.stockImage])
    await approveAndApply(fixture, await prepare(fixture, first.batchId, [first.lotId]))

    const second = await lotOfNewPart()
    const { batchId, lotId } = second
    await answer(fixture, batchId, lotId, 'add_stock_1')
    await confirmImages(fixture, batchId, lotId, null, [second.stockImage])
    const { target } = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === lotId)!
    const edit = async (change: object) => {
      const edited = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: (await snapshotOf(fixture, batchId)).revision,
        change: { lot_id: lotId, part_pk: target!.part_pk, base: null, ...change },
      })
      assert.strictEqual(edited.status, 200, JSON.stringify(edited.value))
    }
    const held = async () => {
      const page = { limit: 50, offset: 0 }
      const operation = { kind: 'list_part_parameters', part: target!.part_pk, ...page } as const
      const found = await fixture.matchReader.list(operation)
      assert.strictEqual(found.kind, 'found', JSON.stringify(found))
      return (found as { rows: { pk: string; template: string; data: string }[] }).rows
    }
    const [row] = await held()
    await edit({
      kind: 'confirm_fill',
      template_pk: '201',
      value: '22 kΩ',
      source: { kind: 'operator' },
      expected: { row_pk: row!.pk, data: '10 kΩ' },
    })
    // The manufacturer as filled in from its name, and the supplier as the operator chose it.
    for (const [role, pk, filled] of [
      ['manufacturer', '603', { company_name: 'company 603' }],
      ['supplier', '602', {}],
    ] as const) {
      const company = await observe(fixture, batchId, 'company', pk)
      const choice = { company, number: `${role}-1` }
      await edit({ kind: 'confirm_company_part', role, choice, ...filled })
    }
    assert.deepEqual(await approveAndApply(fixture, await prepare(fixture, batchId, [lotId])), [
      ['add_manufacturer_part', 'confirmed'],
      ['add_supplier_part', 'confirmed'],
      ['create_stock', 'confirmed'],
      ['link_stock_barcode', 'confirmed'],
      ['parameter_change', 'confirmed'],
      ['stock_attachment', 'confirmed'],
    ])
    assert.deepEqual(
      (await held()).map(({ data }) => data),
      ['22 kΩ'],
    )
  })

  test('the mock lists a category’s links with their templates, as a Research lookup reads them', async (t) => {
    const { fixture } = await devMock(t)
    const found = await fixture.matchReader.linkedTemplates('81')
    assert.strictEqual(found.kind, 'found', JSON.stringify(found))
    const rows = found.kind === 'found' ? found.rows : []
    assert.isNotEmpty(rows)
    assert.include(
      rows.map(({ template }) => template.name),
      'Resistance',
    )
  })
})
