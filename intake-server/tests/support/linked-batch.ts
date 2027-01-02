import { assert, type TestContext } from 'vitest'
import type { CapturePurchaseOrderDto } from '@invimport/contracts'
import { observe } from './batch-routes.ts'
import { catalogueBatch } from './catalogue-batch.ts'
import { PART_144 } from './existing-part-batch.ts'
import { orderedSettings, orderSetting } from './order-settings.ts'

/**
 * Lots on new Parts of their own, and settings that ask for an order. Lot A has a number from the
 * supplier, so it is received. Lot B has none, so by default it is only linked to the order.
 */
export async function linkedBatch(t: TestContext) {
  const batch = await catalogueBatch(t)
  const { capture, edit, fixture } = batch
  await fixture.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  const supplier = { ...PART_144.supplier, is_manufacturer: false, is_supplier: true }
  await fixture.fake.seedCatalogue({ companies: [supplier] })
  const company = await observe(fixture, capture.batch.id, 'company', String(supplier.pk))
  /** Gives a lot's new Part a number from the supplier, so the lot gets a line. */
  const numbered = async (lotId: string, sku: string) => {
    const { part_subject_id: id } = capture.batch.lots.find((lot) => lot.id === lotId)!
    const { choice } = capture.batch.parts.find((part) => part.id === id)!
    assert(choice?.mode === 'create')
    const spec = { ...choice.spec, supplier: { company, sku } }
    await edit({ kind: 'part', id: id!, choice: { mode: 'create', spec } })
  }
  await numbered(capture.a.id, 'M-256')
  const drawer = await observe(fixture, capture.batch.id, 'location', '43')
  const purchaseOrder = orderSetting()
  /** A save of the settings, with a note for the order. */
  const settings = (order: string | null, fields: Partial<CapturePurchaseOrderDto> = {}) => ({
    ...orderedSettings(company, { ...purchaseOrder, ...fields }),
    default_location: { mode: 'set' as const, value: drawer },
    notes: { batch: null, order },
  })
  return { ...batch, numbered, settings }
}
