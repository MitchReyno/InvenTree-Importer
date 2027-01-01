import type { BatchRecordDto } from '@invimport/contracts'
import type { PlanStep } from '#/execution/record-files/targets.ts'
import type { StockLineDetails } from '#/execution/effects/stock-line-details.ts'

/** Where the basis learns who gave one value a step sends. */
export type Giver =
  /** The first of these fields its record in Records has. */
  | { records: readonly string[] }
  /** The fill or change of an existing Part that the operator confirmed. */
  | 'confirmed_change'
  /** Only the operator can set it, and Capture or Media keeps who did. */
  | 'operator'
  /** The app works it out. */
  | 'app'
  /** It names a record the step writes to or uses, which isn't a value anyone gave. */
  | 'record'

interface StepGivers {
  /** The kind of record Records shows the step as, which starts that record's key. */
  shownAs?: BatchRecordDto['type']
  /** By the name each value is sent under. */
  values: Readonly<Record<string, Giver>>
}

const records = (...names: string[]): Giver => ({ records: names })

const STOCK_VALUES = {
  part: 'record',
  location: 'operator',
  quantity: records('quantity'),
  batch: records('batch'),
  packaging: records('packaging'),
  status: records('condition'),
  purchase_price: records('unit_price'),
  purchase_price_currency: records('unit_price'),
  purchase_order: 'record',
  supplier_part: 'record',
} as const satisfies Record<
  | Exclude<keyof StockLineDetails, 'notes'>
  | 'part'
  | 'location'
  | 'quantity'
  | 'purchase_order'
  | 'supplier_part',
  Giver
>

/** The app works a line's amounts out from the lot's, which its stock item's file credits. */
const ORDER_LINE_VALUES = {
  supplier_part: 'record',
  reference: 'app',
  quantity: 'app',
  purchase_price: 'app',
  purchase_price_currency: 'app',
} as const satisfies Record<string, Giver>

/**
 * Who gives each value of each kind of step, or null for a kind no file tells of. Its test sends
 * every value of every kind, and finds each name in a real Records read.
 */
export const GIVERS: Readonly<Record<PlanStep['kind'], StepGivers | null>> = {
  create_part: {
    shownAs: 'part',
    values: {
      name: records('name'),
      description: records('description'),
      category: records('category'),
      tags: records('tags'),
    },
  },
  parameter: { shownAs: 'parameter', values: { template: 'record', data: records('value') } },
  parameter_fill: { values: { template: 'record', data: 'confirmed_change' } },
  parameter_change: { values: { template: 'record', data: 'confirmed_change' } },
  manufacturer: {
    shownAs: 'manufacturer_part',
    values: { manufacturer: records('company'), MPN: records('mpn') },
  },
  add_manufacturer_part: { values: { manufacturer: 'confirmed_change', MPN: 'confirmed_change' } },
  supplier: {
    shownAs: 'supplier_part',
    values: { supplier: records('company'), SKU: records('sku') },
  },
  add_supplier_part: {
    values: { supplier: 'confirmed_change', SKU: 'confirmed_change', manufacturer_part: 'record' },
  },
  part_image: { values: { image: 'operator' } },
  part_attachment: { values: { file: 'operator', comment: 'app' } },
  datasheet_fill: { values: { file: 'operator', comment: 'app' } },
  manufacturer_datasheet: { values: { file: 'operator', comment: 'app' } },
  create_stock: { shownAs: 'stock_item', values: STOCK_VALUES },
  stock_tags: { shownAs: 'stock_item', values: { tags: records('tags') } },
  stock_note: {
    shownAs: 'stock_item',
    // A lot marked approximate and nothing else gets a note that says so.
    values: { title: 'app', text: records('notes', 'approximate') },
  },
  stock_attachment: { values: { photo: 'operator' } },
  link_stock_barcode: { values: { barcode: 'app' } },
  // A company is made from a draft, whose every version keeps who saved it.
  create_company: {
    values: { name: 'operator', description: 'operator', roles: 'operator', logo: 'operator' },
  },
  create_manufacturer: { values: { name: 'operator', roles: 'app' } },
  // The batch's settings give an order's supplier, number and date, and the lots its lines.
  create_order: {
    values: {
      supplier: 'operator',
      supplier_reference: 'operator',
      creation_date: 'operator',
      description: 'app',
      order_currency: 'app',
    },
  },
  order_note: { values: { title: 'app', text: 'operator' } },
  create_order_line: { values: ORDER_LINE_VALUES },
  issue_order: { values: {} },
  complete_order: { values: {} },
  create_category: null,
  create_template: null,
  create_category_link: null,
  create_location: null,
}
