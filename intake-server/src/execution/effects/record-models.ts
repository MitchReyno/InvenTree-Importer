import type { GoneModel } from '#/execution/response.ts'
import type { EffectKind } from './effects-plan.ts'

/** The record an effect makes, or fills; or the one it changes, which something else made. */
type OwnRecord = { makes: GoneModel } | { changes: GoneModel }

/**
 * The record each effect makes, fills or tags. An image has none here: it is a field of its Part,
 * whose 404 `settleDeletedParent` reads. Nor has a link, which its own item read settles.
 */
const OWN_RECORDS: Readonly<Record<EffectKind | 'create_stock', OwnRecord | null>> = {
  create_part: { makes: 'Part' },
  create_stock: { makes: 'StockItem' },
  create_location: { makes: 'StockLocation' },
  create_company: { makes: 'Company' },
  create_category: { makes: 'PartCategory' },
  create_template: { makes: 'ParameterTemplate' },
  create_category_link: { makes: 'PartCategoryParameterTemplate' },
  create_manufacturer: { makes: 'Company' },
  parameter: { makes: 'Parameter' },
  manufacturer: { makes: 'ManufacturerPart' },
  supplier: { makes: 'SupplierPart' },
  parameter_fill: { makes: 'Parameter' },
  parameter_change: { changes: 'Parameter' },
  add_manufacturer_part: { makes: 'ManufacturerPart' },
  add_supplier_part: { makes: 'SupplierPart' },
  part_attachment: { makes: 'Attachment' },
  datasheet_fill: { makes: 'Attachment' },
  stock_attachment: { makes: 'Attachment' },
  manufacturer_datasheet: { makes: 'Attachment' },
  stock_tags: { changes: 'StockItem' },
  stock_note: { makes: 'Note' },
  create_order: { makes: 'PurchaseOrder' },
  order_note: { makes: 'Note' },
  create_order_line: { makes: 'PurchaseOrderLineItem' },
  issue_order: { changes: 'PurchaseOrder' },
  complete_order: { changes: 'PurchaseOrder' },
  part_image: null,
  link_stock_barcode: null,
}

function ownRecord(kind: string) {
  return Object.hasOwn(OWN_RECORDS, kind) ? OWN_RECORDS[kind as keyof typeof OWN_RECORDS] : null
}

export function recordModel(kind: string): GoneModel | null {
  const own = ownRecord(kind)
  return own && ('makes' in own ? own.makes : own.changes)
}

/** Whether an effect of this kind makes a record, rather than changing one that is there. */
export function makesRecord(kind: string) {
  const own = ownRecord(kind)
  return own !== null && 'makes' in own
}

/**
 * The kinds whose effects make a record of the same model as this kind's, so one record can't be
 * both's. A kind that only changes one never takes it from the effect that made it.
 */
export function kindsOfModel(kind: string) {
  const model = recordModel(kind)
  return Object.entries(OWN_RECORDS)
    .filter(([, own]) => own !== null && 'makes' in own && own.makes === model)
    .map(([other]) => other)
}
