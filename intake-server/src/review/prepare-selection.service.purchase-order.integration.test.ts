import { randomUUID } from 'node:crypto'
import type { ManualPreparationResultDto, ManualPreviewDto } from '@invimport/contracts'
import { assert, describe, test, type TestContext } from 'vitest'
import { observe } from '#test/support/batch-routes.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'
import { supplierSettings } from '#test/support/new-supplier.ts'
import { orderedSettings, orderSetting } from '#test/support/order-settings.ts'

useSystemClock()

const SKU = 7101

/** Two lots of Part 144, which Mouser sells as one part number, and a batch that orders from it. */
async function orderedBatch(t: TestContext, parts = [{ pk: SKU, sku: 'M-144' }]) {
  const batch = await existingPartBatch(t)
  const { fixture, batchId, accepted, fake } = batch
  const { pk: supplier, name } = PART_144.supplier
  const sells = (rows: typeof parts) =>
    fake.seedMatch({
      supplierParts: rows.map((row) => ({ ...row, part: 144, supplier, supplier_name: name })),
    })
  await sells(parts)
  const mouser = await observe(fixture, batchId, 'company', String(supplier))
  const drawer = await observe(fixture, batchId, 'location', '43')
  const setting = orderSetting()
  const number = { mode: 'manual', value: ' SO-77 ' } as const
  const ordered = (fields: Partial<typeof setting> = {}) => ({
    ...orderedSettings(mouser, { ...setting, ...fields }, { reference: number }),
    default_location: { mode: 'set' as const, value: drawer },
  })
  await accepted(ordered())
  /** Prepares the lots again with the page's tick for the order's last round. */
  const finishing = async (finishes: boolean, lots = [batch.a]) => {
    const { revision } = (await fixture.http(`/batches/${batchId}`)).value
    const { status, value } = await fixture.http(`/batches/${batchId}/preparations`, {
      expected_batch_revision: revision,
      selected_lot_ids: lots,
      finishes_order: finishes,
    })
    assert.strictEqual(status, 200, JSON.stringify(value))
    const result = value as ManualPreparationResultDto
    return result.status === 'prepared' ? result.preparation : assert.fail(JSON.stringify(result))
  }
  const readings = async () =>
    (await fixture.db.pool.query('SELECT count(*)::int AS count FROM manual_order_reading')).rows[0]
      .count as number
  return { ...batch, mouser, ordered, sells, finishing, readings }
}

const kinds = (preview: ManualPreviewDto) => preview.supported_effects!.map(({ kind }) => kind)

describe('a purchase order through preparation and approval', () => {
  test('two lots of an existing Part are received on a new order, as approved', async (t) => {
    const { a, b, prepared, plan, approve, fake, readings } = await orderedBatch(t)
    await fake.packSupplierPart(String(SKU), 1, 'Reel')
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
      [a, b].map(() => [{ pk: String(SKU) }, true]),
    )
    const planned = effects!.map(({ kind }) => kind)
    assert.sameMembers(
      planned.filter((kind) => kind.includes('order')),
      ['create_order', 'create_order_line', 'create_order_line', 'issue_order', 'complete_order'],
    )
    assert.notInclude(planned, 'link_stock_barcode')
    assert.strictEqual(await readings(), 1)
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
    await accepted(ordered({ receiving: 'link' }))
    const { status, value } = await approve(preview)
    assert.deepEqual([status, value.code], [409, 'stale_preparation'])
  })

  test('once approved, the batch keeps what the order is made with', async (t) => {
    const { prepared, approve, accepted, edit, ordered, refused } = await orderedBatch(t)
    assert.strictEqual((await approve(await prepared())).status, 200)
    const renumbered = ordered()
    renumbered.intent.order.reference = { mode: 'manual', value: 'SO-78' }
    const { status, value } = await edit(renumbered)
    assert.deepEqual(
      [status, value.code, value.fields],
      [409, 'order_already_made', ['order_number']],
    )
    assert.strictEqual(await refused(ordered({ enabled: false })), 'order_unsettled')
    await accepted(ordered({ receiving: 'link' }))
  })

  test('a lot that could be either of two part numbers is blocked, with both named', async (t) => {
    const { a, issues } = await orderedBatch(t, [
      { pk: SKU, sku: 'M-144' },
      { pk: SKU + 1, sku: 'M-144-ND' },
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
    await sells([{ pk: SKU, sku: 'M-144' }])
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
      edit({
        ...settings,
        intent: { ...settings.intent, purchase_order: orderSetting({ missing_sku: missing }) },
      })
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
