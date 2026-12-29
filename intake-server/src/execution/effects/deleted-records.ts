import { recordGone, responseObject, type GoneModel } from '#/execution/response.ts'

/** The records other effects are written to or name, and so can't once InvenTree deleted them. */
export type TargetModel = Extract<
  GoneModel,
  | 'Part'
  | 'StockItem'
  | 'ManufacturerPart'
  | 'StockLocation'
  | 'PartCategory'
  | 'ParameterTemplate'
  | 'PartCategoryParameterTemplate'
  | 'Company'
  | 'Attachment'
  | 'PurchaseOrder'
  | 'PurchaseOrderLineItem'
>

export interface TargetRecord {
  model: TargetModel
  pk: string
}

/** A journalled read answered 404: the request it kept and the reply, whose body it may not have. */
export interface MissingReply {
  requestBytes: Buffer
  status: number | null
  responseBytes: Buffer | null
}

/** The reads of those records the executor journals, by the `kind` each request names. */
const READ_MODELS: Readonly<Record<string, TargetModel>> = {
  get_part: 'Part',
  get_tagged_part: 'Part',
  create_part: 'Part',
  get_stock: 'StockItem',
  get_tagged_stock: 'StockItem',
  create_stock: 'StockItem',
  manufacturer: 'ManufacturerPart',
  add_manufacturer_part: 'ManufacturerPart',
  get_location: 'StockLocation',
  create_location: 'StockLocation',
  get_category: 'PartCategory',
  create_category: 'PartCategory',
  get_parameter_template: 'ParameterTemplate',
  create_template: 'ParameterTemplate',
  get_category_parameter: 'PartCategoryParameterTemplate',
  create_category_link: 'PartCategoryParameterTemplate',
  get_company: 'Company',
  create_company: 'Company',
  create_manufacturer: 'Company',
  get_part_attachment: 'Attachment',
  get_order: 'PurchaseOrder',
  create_order: 'PurchaseOrder',
  create_order_line: 'PurchaseOrderLineItem',
}

function readTarget(requestBytes: Buffer): TargetRecord | null {
  const { kind, pk } = responseObject(requestBytes)
  const model =
    typeof kind === 'string' && Object.hasOwn(READ_MODELS, kind) ? READ_MODELS[kind] : undefined
  return model && typeof pk === 'string' ? { model, pk } : null
}

export interface DeletedRecords {
  has(target: TargetRecord | null): boolean
}

function keyOf(target: TargetRecord) {
  return `${target.model}:${target.pk}`
}

/**
 * The records a run's own journal proves deleted, whichever effect's read or check
 * was told so. InvenTree never reuses a PK, so one deleted-record 404 (`recordGone`) is final.
 */
export function deletedRecords(replies: readonly MissingReply[]): DeletedRecords {
  const keys = new Set<string>()
  for (const reply of replies) {
    const target = readTarget(reply.requestBytes)
    if (!target || reply.status === null || reply.responseBytes === null) {
      continue
    }
    if (recordGone(reply.status, reply.responseBytes, target.model)) {
      keys.add(keyOf(target))
    }
  }
  return { has: (target) => target !== null && keys.has(keyOf(target)) }
}
