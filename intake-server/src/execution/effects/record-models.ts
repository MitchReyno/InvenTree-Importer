import type { GoneModel } from '#/execution/response.ts'
import type { EffectKind } from './effects-plan.ts'

/**
 * The record each effect makes, fills or tags. An image has none here: it is a field of its Part,
 * whose 404 `settleDeletedParent` reads. Nor has a link, which its own item read settles.
 */
const OWN_MODELS: Readonly<Record<EffectKind | 'create_stock', GoneModel | null>> = {
  create_part: 'Part',
  create_stock: 'StockItem',
  create_location: 'StockLocation',
  create_company: 'Company',
  create_category: 'PartCategory',
  create_template: 'ParameterTemplate',
  create_category_link: 'PartCategoryParameterTemplate',
  create_manufacturer: 'Company',
  parameter: 'Parameter',
  manufacturer: 'ManufacturerPart',
  supplier: 'SupplierPart',
  parameter_fill: 'Parameter',
  part_attachment: 'Attachment',
  datasheet_fill: 'Attachment',
  stock_attachment: 'Attachment',
  stock_tags: 'StockItem',
  part_image: null,
  link_stock_barcode: null,
}

export function recordModel(kind: string): GoneModel | null {
  return Object.hasOwn(OWN_MODELS, kind) ? OWN_MODELS[kind as keyof typeof OWN_MODELS] : null
}

/**
 * The kinds whose effects make a record of the same model as this kind's, so one record can't be
 * both's. Tags change the item another effect made.
 */
export function kindsOfModel(kind: string) {
  const model = recordModel(kind)
  if (model === null) {
    return []
  }
  return Object.entries(OWN_MODELS)
    .filter(([other, made]) => made === model && other !== 'stock_tags')
    .map(([other]) => other)
}
