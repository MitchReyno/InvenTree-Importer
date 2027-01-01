import { parse } from 'node:path'
import { companyHeld } from './inventree-1.5.0-catalogue-fake.ts'
import {
  FIRST_PKS,
  modelId,
  plainName,
  unmodelledAnswer,
  type Answer,
  type Client,
  type ImageFile,
  type Json,
} from './inventree-1.5.0-shared.ts'
import { formParts, parseAttachmentMultipart, type FormPart } from './part-attachment-fake.ts'

// The files `/5` uploads: attachments, Part images and company logos.

/** 1.5.0's API schema: `Attachment.comment`. */
const MAX_COMMENT_LENGTH = 250

/** The types of file `/5` attaches, by the extension Caddy would serve each under. */
const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  json: 'application/json',
  zip: 'application/zip',
}

/** `/5` names its files for people, such as `datasheet.pdf`. */
const UPLOADED_FILES = {
  filename: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  mediaTypes: Object.values(FILE_TYPES),
}

/** `category_attachment_refused.json` and `location_attachment_refused.json`. */
const REFUSED_ATTACHMENT_MODELS = new Set(['partcategory', 'stocklocation'])

/** An attachment's file, on any record `/5` attaches one to. */
export const ATTACHMENT_FILE =
  /^\/media\/attachments\/(part|stockitem|manufacturerpart|supplierpart|company|purchaseorder)\/([1-9][0-9]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/

/** A Part image, under the name `patchPartImage` gives it. */
export const PART_IMAGE_FILE = /^\/media\/part_images\/[a-z0-9-]+\.(png|jpg)$/

/**
 * The image types the app sends (`imageMultipart`, src/execution/company-wire.ts), with the bytes
 * each file begins with.
 */
const IMAGE_TYPES = {
  png: { mediaType: 'image/png', signature: Buffer.from('89504e470d0a1a0a', 'hex') },
  jpg: { mediaType: 'image/jpeg', signature: Buffer.from('ffd8ff', 'hex') },
} as const

export type Upload = ReturnType<typeof parseAttachmentMultipart>

/** Whether a form's part is a plain field, as the app sends every part but the file. */
function isText({ filename, mediaType }: FormPart) {
  return filename === undefined && mediaType === undefined
}

/**
 * A form in the app's image framing: text fields, and one `image` file whose name, type and first
 * bytes agree. Null for any other form.
 */
export function imageForm(
  bytes: Buffer,
  contentType: string,
): { body: Json; image: ImageFile } | null {
  let parts
  try {
    parts = formParts(bytes, contentType)
  } catch {
    return null
  }
  const file = parts.find((part) => part.name === 'image')
  const fields = parts.filter((part) => part !== file)
  const extension = /^bench-[a-f0-9-]+\.(png|jpg)$/.exec(file?.filename ?? '')?.[1] as
    keyof typeof IMAGE_TYPES | undefined
  if (!file || !extension || !fields.every(isText)) {
    return null
  }
  const { mediaType, signature } = IMAGE_TYPES[extension]
  const begins = file.bytes.subarray(0, signature.length).equals(signature)
  if (file.mediaType !== mediaType || !begins || file.bytes.length === signature.length) {
    return null
  }
  const body = Object.fromEntries(fields.map((part) => [part.name, part.bytes.toString('utf8')]))
  return { body, image: { extension, bytes: file.bytes } }
}

/** An upload whose framing and fields the recordings or 1.5.0's API schema cover, or null. */
export function readUpload(bytes: Buffer, contentType: string): Upload | null {
  let upload: Upload
  let fields
  try {
    upload = parseAttachmentMultipart(bytes, contentType, UPLOADED_FILES)
    fields = formParts(bytes, contentType).filter((part) => part.name !== 'attachment')
  } catch {
    return null
  }
  const covered =
    fields.every(isText) &&
    FILE_TYPES[upload.filename.split('.').at(-1)!] === upload.mediaType &&
    upload.bytes.length > 0 &&
    modelId(upload.modelId) !== null &&
    plainName(upload.comment, MAX_COMMENT_LENGTH)
  return covered ? upload : null
}

async function attachmentTargetHeld(client: Client, modelType: string, pk: string) {
  if (modelType === 'company') {
    return companyHeld(client, pk)
  }
  const list = {
    manufacturerpart: 'fake_listed_manufacturer_part',
    supplierpart: 'fake_listed_supplier_part',
    purchaseorder: 'fake_order',
  }[modelType]
  if (!list) {
    return false
  }
  const held = await client.query(`SELECT 1 FROM ${list} WHERE pk = $1`, [pk])
  return Boolean(held.rowCount) || (list !== 'fake_order' && (await companyPartDeleted(client, pk)))
}

/**
 * Whether a run made this company part and someone deleted it since. An upload naming one is
 * stored: neither `AttachmentSerializer.save` (common/serializers.py) nor `Attachment.save`
 * (common/models.py) looks the record up.
 */
async function companyPartDeleted(client: Client, pk: string) {
  const issued = await client.query(
    `SELECT 1 FROM fake_supported_pk
     WHERE is_called AND $1::bigint BETWEEN ${FIRST_PKS.supported} AND last_value
       AND NOT EXISTS (SELECT 1 FROM fake_manufacturer_part WHERE pk = $1::bigint)
       AND NOT EXISTS (SELECT 1 FROM fake_supplier_part WHERE pk = $1::bigint)
       AND NOT EXISTS (SELECT 1 FROM fake_parameter WHERE pk = $1::bigint)`,
    [pk],
  )
  return Boolean(issued.rowCount)
}

/** Whether an attachment of this record, seeded or uploaded, has the file name already. */
async function fileNameTaken(client: Client, { modelType, modelId: pk, filename }: Upload) {
  const taken = await client.query(
    `SELECT 1 FROM fake_attachment
     WHERE model_type = $1 AND model_id = $2 AND filename = $3`,
    [modelType, pk, filename],
  )
  return Boolean(taken.rowCount)
}

/**
 * Checks an upload's record inside the transaction that stores it. The `*_attachment_upload.json`
 * recordings cover manufacturer parts, supplier parts, companies and Parts; categories and
 * locations are refused. Null stores the upload.
 */
export async function uploadRefusal(client: Client, upload: Upload): Promise<Answer | null> {
  const { modelType, modelId: pk } = upload
  if (REFUSED_ATTACHMENT_MODELS.has(modelType)) {
    return { status: 400, body: { model_type: [`"${modelType}" is not a valid choice.`] } }
  }
  const anyRecord = ['part', 'stockitem'].includes(modelType)
  if (!anyRecord && !(await attachmentTargetHeld(client, modelType, pk))) {
    return unmodelledAnswer('attachment_target')
  }
  return null
}

/**
 * The name an upload's file is stored under. A name the record already has gets `_` and seven random
 * letters or digits before the extension (1.7.8's `stock_attachment_upload_same_name.json`, recorded
 * for a stock item). The fake counts instead.
 */
export async function storedFilename(client: Client, upload: Upload) {
  const { name, ext } = parse(upload.filename)
  let filename = upload.filename
  for (let copy = 1; await fileNameTaken(client, { ...upload, filename }); copy += 1) {
    filename = `${name}_copy${String(copy).padStart(3, '0')}${ext}`
  }
  return filename
}
