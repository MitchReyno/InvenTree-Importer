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

/** What each record's last look found. */
export interface LastLooks extends DeletedRecords {
  /**
   * The owner InvenTree deleted `record` with: `owner`, who had it when it was made, or the one it
   * was moved to since. Null when neither was, or a look has had the record after that.
   */
  goneWith(record: TargetRecord, owner: TargetRecord): TargetRecord | null
}

/** The field of a record that names an owner InvenTree deletes it with (`on_delete=CASCADE`). */
const OWNER_FIELDS: Partial<Record<TargetModel, Partial<Record<TargetModel, string>>>> = {
  StockItem: { Part: 'part' },
  ManufacturerPart: { Part: 'part', Company: 'manufacturer' },
  SupplierPart: { Part: 'part', Company: 'supplier' },
}

/** Whether InvenTree deletes a record of this model with its owner, unless it was moved first. */
export const goesWithOwner = ({ model }: TargetRecord) => Object.hasOwn(OWNER_FIELDS, model)

function keyOf(target: TargetRecord) {
  return `${target.model}:${target.pk}`
}

/** The record a read asked for, when it answered with that one. */
function recordFound({ pk }: TargetRecord, status: number, bytes: Buffer) {
  if (status !== 200) {
    return null
  }
  try {
    const body = responseObject(bytes)
    return responsePk(body.pk) === pk ? body : null
  } catch {
    return null
  }
}

interface Seen {
  at: number
  body: Record<string, unknown>
}

/** The owner a record had when it was last seen, or the one it was made on. */
function ownerThen(record: TargetRecord, owner: TargetRecord, seen: Seen | undefined) {
  const field = OWNER_FIELDS[record.model]?.[owner.model]
  const named = field && seen?.body[field]
  return typeof named === 'number' || typeof named === 'string'
    ? { model: owner.model, pk: String(named) }
    : owner
}

/**
 * The records these replies prove deleted, whichever effect's read or check was told so. InvenTree
 * never reuses a PK, so one deleted-record 404 (`recordGone`) stands unless a later reply has the
 * record, as after a backup is restored. Replies are read oldest first. `pks` names them all.
 */
export function deletedRecords(replies: readonly RecordReply[]): LastLooks & { pks: string[] } {
  const found = new Map<string, TargetRecord & { at: number }>()
  const seen = new Map<string, Seen>()
  for (const [at, reply] of replies.entries()) {
    const target = readTarget(reply.requestBytes)
    if (!target || reply.status === null || reply.responseBytes === null) {
      continue
    }
    if (recordGone(reply.status, reply.responseBytes, target.model)) {
      found.set(keyOf(target), { ...target, at })
      continue
    }
    const body = recordFound(target, reply.status, reply.responseBytes)
    if (body) {
      found.delete(keyOf(target))
      seen.set(keyOf(target), { at, body })
    }
  }
  return {
    has: (target) => target !== null && found.has(keyOf(target)),
    goneWith(record, owner) {
      const last = seen.get(keyOf(record))
      const holder = ownerThen(record, owner, last)
      const lost = found.get(keyOf(holder))
      return lost && (!last || last.at < lost.at) ? holder : null
    },
    pks: [...new Set([...found.values()].map(({ pk }) => pk))],
  }
}
