import { responseObject, responsePk, type GoneModel } from '#/execution/response.ts'
import { attachmentMultipart } from '#/execution/attachments/part-attachment-wire.ts'
import type { SupportedMutationKind } from '#/inventory/transport.ts'
import type { RecordFileModel } from './model.ts'

export interface RecordFileUpload {
  recordModel: RecordFileModel
  recordPk: string
  name: string
  comment: string
  fileDigest: Buffer
}

/** How each record is read, and the model InvenTree names when it was deleted. */
export const RECORD_READS: Readonly<
  Record<RecordFileModel, { kind: SupportedMutationKind; gone: GoneModel }>
> = {
  part: { kind: 'create_part', gone: 'Part' },
  manufacturerpart: { kind: 'manufacturer', gone: 'ManufacturerPart' },
  supplierpart: { kind: 'supplier', gone: 'SupplierPart' },
  stockitem: { kind: 'create_stock', gone: 'StockItem' },
  company: { kind: 'create_company', gone: 'Company' },
  purchaseorder: { kind: 'create_order', gone: 'PurchaseOrder' },
}

export function recordFileMultipart(file: RecordFileUpload, bytes: Buffer) {
  return attachmentMultipart({
    seed: file.fileDigest.toString('hex'),
    model: file.recordModel,
    modelPk: file.recordPk,
    comment: file.comment,
    filename: file.name,
    mediaType: 'application/json',
    bytes,
  })
}

export interface FoundAttachment {
  pk: string
  path: string
}

/** Where an attachment's file is, if it is one on this file's record. */
export function attachmentOn(
  row: Record<string, unknown>,
  file: RecordFileUpload,
): FoundAttachment | null {
  try {
    const onRecord =
      row.model_type === file.recordModel && responsePk(row.model_id) === file.recordPk
    return onRecord && typeof row.attachment === 'string' && row.attachment
      ? { pk: responsePk(row.pk), path: row.attachment }
      : null
  } catch {
    return null
  }
}

/**
 * The listed attachments that may be this file: those with its name, or with the `_` and seven
 * characters Django adds to a name that is taken (`stock_attachment_upload_same_name.json`).
 */
export function listedAs(bytes: Buffer, file: RecordFileUpload): FoundAttachment[] {
  const { results } = responseObject(bytes)
  if (!Array.isArray(results)) {
    throw new Error('attachment_list_invalid')
  }
  return results.flatMap((row: unknown) => {
    const found =
      row && typeof row === 'object' ? attachmentOn(row as Record<string, unknown>, file) : null
    return found && named(found.path, file.name) ? [found] : []
  })
}

function named(path: string, name: string) {
  const last = path.slice(path.lastIndexOf('/') + 1)
  const stem = name.slice(0, -'.json'.length)
  return (
    last === name || (last.startsWith(`${stem}_`) && /^_\w{7}\.json$/.test(last.slice(stem.length)))
  )
}
