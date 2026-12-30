import type { RecordFileModel } from '#/execution/record-files/model.ts'
import { recordGone, responseObject, responsePk, type GoneModel } from '#/execution/response.ts'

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
  // No other effect names these two, so only what is shown asks for them.
  | 'Parameter'
  | 'SupplierPart'
>

export interface TargetRecord {
  model: TargetModel
  pk: string
}

/** A journalled read's reply: the request it kept and the answer, whose body it may not have. */
export interface RecordReply {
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
  parameter: 'Parameter',
  supplier: 'SupplierPart',
}

/** The records the provenance pass reads before it attaches a file, by the `model` it names. */
const FILE_MODELS: Readonly<Record<RecordFileModel, TargetModel>> = {
  part: 'Part',
  manufacturerpart: 'ManufacturerPart',
  supplierpart: 'SupplierPart',
  stockitem: 'StockItem',
  company: 'Company',
}

function named(models: Readonly<Record<string, TargetModel>>, name: unknown) {
  return typeof name === 'string' && Object.hasOwn(models, name) ? models[name] : undefined
}

function readTarget(requestBytes: Buffer): TargetRecord | null {
  const { kind, model: ofFile, pk } = responseObject(requestBytes)
  const model = kind === 'read' ? named(FILE_MODELS, ofFile) : named(READ_MODELS, kind)
  return model && typeof pk === 'string' ? { model, pk } : null
}

export interface DeletedRecords {
  has(target: TargetRecord | null): boolean
}

function keyOf(target: TargetRecord) {
  return `${target.model}:${target.pk}`
}

/** Whether a read answered with the record it asked for. */
function recordFound({ pk }: TargetRecord, status: number, bytes: Buffer) {
  if (status !== 200) {
    return false
  }
  try {
    return responsePk(responseObject(bytes).pk) === pk
  } catch {
    return false
  }
}

/**
 * The records these replies prove deleted, whichever effect's read or check was told so. InvenTree
 * never reuses a PK, so one deleted-record 404 (`recordGone`) stands unless a later reply has the
 * record, as after a backup is restored. Replies are read oldest first. `pks` names them all.
 */
export function deletedRecords(
  replies: readonly RecordReply[],
): DeletedRecords & { pks: string[] } {
  const found = new Map<string, TargetRecord>()
  for (const reply of replies) {
    const target = readTarget(reply.requestBytes)
    if (!target || reply.status === null || reply.responseBytes === null) {
      continue
    }
    if (recordGone(reply.status, reply.responseBytes, target.model)) {
      found.set(keyOf(target), target)
    } else if (recordFound(target, reply.status, reply.responseBytes)) {
      found.delete(keyOf(target))
    }
  }
  return {
    has: (target) => target !== null && found.has(keyOf(target)),
    pks: [...new Set([...found.values()].map(({ pk }) => pk))],
  }
}
