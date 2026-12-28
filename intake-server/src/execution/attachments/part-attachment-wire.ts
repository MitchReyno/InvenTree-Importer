import { createHash } from 'node:crypto'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { id, pk } from '#/execution/plan.ts'
import { responseObject, responsePk } from '#/execution/response.ts'

export interface PartAttachmentWire {
  artifactKey: string
  partPk: string
  version: MediaPlanEvidence
  /** What a datasheet is attached as; other attachments name their artifact. */
  comment?: string
  /** The model a file goes on when it isn't a Part; `partPk` is then that record's PK. */
  modelType?: 'stockitem' | 'manufacturerpart'
}
export interface PartAttachmentMetadata {
  pk: string
  partPk: string
  path: string
  filename: string
  comment: string
  byteSize: string
}

export function partAttachmentFilename(wire: PartAttachmentWire) {
  const extension =
    wire.version.mediaType === 'application/pdf'
      ? 'pdf'
      : wire.version.mediaType === 'image/jpeg'
        ? 'jpg'
        : 'png'
  return `bench-${wire.artifactKey}.${extension}`
}

/**
 * Whether a stored file has the name the wire gave it. When the record already has a file of that
 * name, Django stores the new one under it with `_` and seven letters or digits before the
 * extension (`Storage.get_alternative_name`, django/core/files/storage/base.py).
 */
function storedAs(wire: PartAttachmentWire, filename: unknown) {
  if (typeof filename !== 'string') {
    return false
  }
  return filename.replace(/_[A-Za-z0-9]{7}(?=\.[a-z]+$)/, '') === partAttachmentFilename(wire)
}

export function partAttachmentComment(wire: PartAttachmentWire) {
  return wire.comment ?? `Bench Intake artifact ${wire.artifactKey}`
}

/** A deterministic recipe binds multipart framing and retained file bytes to one request intent. */
export function partAttachmentMultipart(wire: PartAttachmentWire, bytes: Buffer) {
  if (
    String(bytes.length) !== wire.version.byteSize ||
    createHash('sha256').update(bytes).digest('hex') !== wire.version.blobDigest
  ) {
    throw new Error('approved_part_attachment_bytes_changed')
  }
  id(wire.artifactKey)
  pk(wire.partPk)
  return attachmentMultipart({
    seed: `${wire.artifactKey}:${wire.version.blobDigest}`,
    model: wire.modelType ?? 'part',
    modelPk: wire.partPk,
    comment: partAttachmentComment(wire),
    filename: partAttachmentFilename(wire),
    mediaType: wire.version.mediaType,
    bytes,
  })
}

export interface AttachmentUpload {
  /** What the boundary is made from, so the same upload always has the same framing. */
  seed: string
  model: string
  modelPk: string
  comment: string
  filename: string
  mediaType: string
  bytes: Buffer
}

/** An attachment create as InvenTree takes one. The caller has checked every field. */
export function attachmentMultipart(upload: AttachmentUpload) {
  const { bytes } = upload
  let boundary = ''
  for (let counter = 0; counter < 16; counter += 1) {
    const candidate = `bench-${createHash('sha256').update(`${upload.seed}:${counter}`).digest('hex').slice(0, 48)}`
    if (!bytes.includes(Buffer.from(candidate))) {
      boundary = candidate
      break
    }
  }
  if (!boundary) {
    throw new Error('multipart_boundary_unavailable')
  }
  const fields = {
    model_type: upload.model,
    model_id: upload.modelPk,
    comment: upload.comment,
  }
  const chunks: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    )
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="${upload.filename}"\r\nContent-Type: ${upload.mediaType}\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  )
  const body = Buffer.concat(chunks)
  return {
    body,
    contentType: `multipart/form-data; boundary=${boundary}`,
    digest: createHash('sha256').update(body).digest('hex'),
  }
}

/** The fields of an attachment's own record that differ from the upload the wire describes. */
export function attachmentDifferences(row: Record<string, unknown>, wire: PartAttachmentWire) {
  const expected: Record<string, boolean> = {
    model_type: row.model_type === (wire.modelType ?? 'part'),
    model_id: sameId(row.model_id, wire.partPk),
    file_size: String(row.file_size) === wire.version.byteSize,
    filename: storedAs(wire, row.filename),
    comment: row.comment === partAttachmentComment(wire),
  }
  return Object.keys(expected).filter((field) => !expected[field])
}

function sameId(value: unknown, expected: string) {
  try {
    return responsePk(value) === expected
  } catch {
    return false
  }
}

export function partAttachmentMetadata(
  bytes: Buffer,
  expectedPk: string,
  wire: PartAttachmentWire,
): PartAttachmentMetadata {
  const row = responseObject(bytes)
  if (
    responsePk(row.pk) !== expectedPk ||
    attachmentDifferences(row, wire).length ||
    typeof row.attachment !== 'string' ||
    !row.attachment
  ) {
    throw new Error('part_attachment_domain_changed')
  }
  return {
    pk: expectedPk,
    partPk: wire.partPk,
    path: row.attachment,
    filename: row.filename as string,
    comment: partAttachmentComment(wire),
    byteSize: wire.version.byteSize,
  }
}

export function samePartAttachmentBytes(bytes: Buffer, wire: PartAttachmentWire) {
  return (
    String(bytes.length) === wire.version.byteSize &&
    createHash('sha256').update(bytes).digest('hex') === wire.version.blobDigest
  )
}
