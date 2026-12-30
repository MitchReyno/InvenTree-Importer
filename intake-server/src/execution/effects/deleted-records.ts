import { RECORD_READS } from '#/execution/record-files/file-wire.ts'
import { recordGone, responseObject, responsePk, type GoneModel } from '#/execution/response.ts'
import { recordModel } from './record-models.ts'

export type TargetModel = GoneModel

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

/**
 * The executor's reads of one record, by the `kind` each request names. A check of a step's own
 * record names the step's kind instead (`recordModel`).
 */
const READ_MODELS: Readonly<Record<string, TargetModel>> = {
  get_part: 'Part',
  get_tagged_part: 'Part',
  get_stock: 'StockItem',
  get_tagged_stock: 'StockItem',
  get_location: 'StockLocation',
  get_category: 'PartCategory',
  get_parameter_template: 'ParameterTemplate',
  get_category_parameter: 'PartCategoryParameterTemplate',
  get_company: 'Company',
  get_part_attachment: 'Attachment',
  get_order: 'PurchaseOrder',
}

function readModel({ kind, model }: Record<string, unknown>) {
  if (kind === 'read') {
    // The provenance pass's read of a record before it attaches a file.
    return entry(RECORD_READS, model)?.gone ?? null
  }
  return entry(READ_MODELS, kind) ?? (typeof kind === 'string' ? recordModel(kind) : null)
}

function entry<T>(entries: Readonly<Record<string, T>>, name: unknown) {
  return typeof name === 'string' && Object.hasOwn(entries, name) ? entries[name] : undefined
}

function readTarget(requestBytes: Buffer): TargetRecord | null {
  const request = responseObject(requestBytes)
  const model = readModel(request)
  return model && typeof request.pk === 'string' ? { model, pk: request.pk } : null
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
