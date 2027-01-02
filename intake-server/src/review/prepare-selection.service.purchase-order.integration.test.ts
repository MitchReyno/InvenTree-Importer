import { settingsSave } from '@invimport/contracts/testing'
import { randomUUID } from 'node:crypto'
import type { ManualPreviewDto, PreparationNodeDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { observe } from '#test/support/batch-routes.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { supplierSettings } from '#test/support/new-supplier.ts'
import { orderSetting } from '#test/support/order-settings.ts'
import { orderedBatch, ORDERED_PART } from '#test/support/ordered-batch.ts'

useSystemClock()

const kinds = (preview: ManualPreviewDto) => preview.supported_effects!.map(({ kind }) => kind)

describe('a purchase order through preparation and approval', () => {
  test('two lots of an existing Part are received on a new order, as approved', async (t) => {
    const { a, b, prepared, plan, approve, fake, fixture, readings } = await orderedBatch(t)
    await fake.packSupplierPart(String(ORDERED_PART), 1, 'Reel')
    const preview = await prepared([a, b])
    assert.deepInclude(preview.order_plan, {
      existing: null,
      supplier_label: 'Mouser',
      number: 'SO-77',
      receiving: 'receive',
      finishes: { offered: true, chosen: true, outstanding: [] },
    })
    const { purchaseOrder, effects } = await plan(preview)
    assert.deepEqual(
      purchaseOrder!.lots.map(({ supplierPart, line }) => [supplierPart, line !== null]),
      [a, b].map(() => [{ pk: String(ORDERED_PART) }, true]),
    )
    const planned = effects!.map(({ kind }) => kind)
    assert.sameMembers(
      planned.filter((kind) => kind.includes('order')),
      ['create_order', 'create_order_line', 'create_order_line', 'issue_order', 'complete_order'],
    )
    assert.notInclude(planned, 'link_stock_barcode')
    assert.strictEqual(await readings(), 1)
    const tree = (await fixture.http(`/preparations/${preview.id}/tree`)).value
    assert.isTrue(tree.complete)
    const nodes = tree.nodes as PreparationNodeDto[]
    assert.lengthOf(
      nodes.filter(({ kind, state }) => kind === 'order_line' && state === 'new'),
      2,
    )
    const { status, value } = await approve(preview)
    assert.strictEqual(status, 200, JSON.stringify(value))
  })

  test('the tick for its last round is kept, and lots still to come leave it off', async (t) => {
    const { prepared, plan, finishing, approve } = await orderedBatch(t)
    const first = await prepared()
    assert.deepInclude(first.order_plan!.finishes, { offered: true, chosen: false })
    assert.notInclude(kinds(first), 'complete_order')
    const last = await finishing(true)
    assert.isTrue((await plan(last)).purchaseOrder!.finishes)
    assert.strictEqual((await approve(last)).status, 200)
  })

  test('approval refuses an order whose settings changed since', async (t) => {
    const { prepared, approve, accepted, ordered } = await orderedBatch(t)
    const preview = await prepared()
    await accepted(await ordered({ receiving: 'link' }))
    const { status, value } = await approve(preview)
    assert.deepEqual([status, value.code], [409, 'stale_preparation'])
  })

  test('once approved, the batch keeps what the order is made with', async (t) => {
    const { prepared, approve, accepted, edit, ordered, refused } = await orderedBatch(t)
    assert.strictEqual((await approve(await prepared())).status, 200)
    const renumbered = await ordered({}, { number: 'SO-78' })
    const { status, value } = await edit(renumbered)
    assert.deepEqual(
      [status, value.code, value.fields],
      [409, 'order_already_made', ['order_number']],
    )
    assert.strictEqual(await refused(await ordered({ enabled: false })), 'order_unsettled')
    await accepted(await ordered({ receiving: 'link' }))
  })

  test('a lot that could be either of two part numbers is blocked, with both named', async (t) => {
    const { a, issues } = await orderedBatch(t, [
      { pk: ORDERED_PART, sku: 'M-144' },
      { pk: ORDERED_PART + 1, sku: 'M-144-ND' },
    ])
    const [issue, ...more] = await issues()
    assert.isEmpty(more)
    assert.deepEqual([issue!.code, issue!.lot_id], ['order_supplier_part_unclear', a])
    assert.include(issue!.message, '“M-144” and “M-144-ND”')
  })

  test('a number confirmed for a lot stays once its Part has another there', async (t) => {
    const batch = await orderedBatch(t, [])
    const { a, accepted, companyPart, mouser, issues, sells } = batch
    await accepted(companyPart('supplier', { company: mouser, number: 'M-9' }))
    await sells([{ pk: ORDERED_PART, sku: 'M-144' }])
    const [issue, ...more] = await issues()
    assert.isEmpty(more)
    assert.deepEqual([issue!.code, issue!.lot_id], ['order_supplier_part_unclear', a])
    assert.include(issue!.message, '“M-9”')
    assert.include(issue!.message, '“M-144”')
  })

  test('orders InvenTree doesn’t show in full leave nothing prepared', async (t) => {
    const { fake, codes, readings } = await orderedBatch(t)
    await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', 'perhaps')
    assert.deepEqual(await codes(), ['inventory_read_unavailable'])
    assert.strictEqual(await readings(), 0)
  })

  test('new Parts with no number get a made-up one each, or no line', async (t) => {
    const batch = await catalogueBatch(t)
    const { capture, edit, prepared, approve } = batch
    const both = [capture.a.id, capture.b.id]
    const rockby = { draft_id: randomUUID(), name: 'Rockby' }
    const settings = {
      ...supplierSettings([rockby]),
      default_location: {
        mode: 'set' as const,
        value: await observe(batch.fixture, capture.batch.id, 'location', '43'),
      },
    }
    const ask = (missing: 'link' | 'placeholder') =>
      edit(
        settingsSave(capture.batch, {
          ...settings,
          intent: { ...settings.intent, purchase_order: orderSetting({ missing_sku: missing }) },
        }),
      )
    await ask('placeholder')
    const made = await prepared(both)
    assert.lengthOf(
      kinds(made).filter((kind) => kind === 'supplier'),
      2,
    )
    assert.lengthOf(
      kinds(made).filter((kind) => kind === 'create_order_line'),
      2,
    )
    await ask('link')
    const linked = await prepared(both)
    assert.notIncludeMembers(kinds(linked), ['supplier'])
    assert.notInclude(kinds(linked), 'create_order_line')
    assert.lengthOf(linked.order_plan!.lots, 2)
    const { status, value } = await approve(linked)
    assert.strictEqual(status, 200, JSON.stringify(value))
  })
})
