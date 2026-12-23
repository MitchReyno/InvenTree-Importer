import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import {
  CATALOGUE_ROUTES,
  catalogueFakeRequest,
  companyHeld,
  initializeCatalogueFake,
} from './inventree-1.5.0-catalogue-fake.ts'
import { multipartFields } from './effects-fake.ts'
import { COMPANY_PARTS, type CompanyPartFamily } from './inventree-1.5.0-owned-writes.ts'
import {
  modelId,
  notFound,
  objectBody,
  partDeleted,
  plainName,
  reply,
  routed,
  unmodelled,
  unmodelledAnswer,
  type Answer,
  type Client,
  type Route,
} from './inventree-1.5.0-shared.ts'
import { initializeStockDetails } from './inventree-1.5.0-stock-details.ts'
import { FIFTH_FILES, parseAttachmentMultipart } from './part-attachment-fake.ts'

// What `/5` adds to the InvenTree 1.5.0 behaviour outside stock items: its routes, the parts a
// company makes or sells, and attachments on the new kinds of record.

/** `docs/InvenTree API.yaml`: `Attachment.comment`. */
const MAX_COMMENT_LENGTH = 250

/** The types of file `/5` attaches, by the extension Caddy would serve each under. */
const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  json: 'application/json',
  zip: 'application/zip',
}

/** `category_attachment_refused.json` and `location_attachment_refused.json`. */
const REFUSED_ATTACHMENT_MODELS = new Set(['partcategory', 'stocklocation'])

/**
 * The models whose attachment list the fake answers: `manufacturer_part_attachment_list.json`,
 * `stock_attachment_list.json`, and Match's own list of a Part's.
 */
const LISTED_ATTACHMENT_MODELS = new Set(['part', 'stockitem', 'manufacturerpart'])

/** An attachment's file, on any record `/5` attaches one to. */
export const FIFTH_ATTACHMENT_FILE =
  /^\/media\/attachments\/(part|stockitem|manufacturerpart|supplierpart|company)\/([1-9][0-9]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/

export const FIFTH_ROUTES: Route[] = [
  ...CATALOGUE_ROUTES,
  { method: 'PATCH', path: /^\/api\/stock\/[1-9][0-9]*\/$/ },
  { method: 'GET', path: FIFTH_ATTACHMENT_FILE },
]

/**
 * The `/5` tables, and Match's manufacturer and supplier part rows joined with the ones the run
 * created, as the server lists both.
 */
export async function initializeFifthFake(pool: Pool) {
  await initializeStockDetails(pool)
  await initializeCatalogueFake(pool)
  const created = (family: string, code: string) => `
    SELECT made.pk, (made.body->>'part')::bigint, made.body->>'${code}',
           company.pk, company.name
    FROM fake_supported made
    JOIN fake_known_company company ON company.pk = (made.body->>'${family}')::bigint
    WHERE made.family = '${family}'`
  await pool.query(
    `CREATE OR REPLACE VIEW fake_listed_manufacturer_part AS
       SELECT pk, part, mpn, manufacturer, manufacturer_name FROM fake_match_manufacturer_part
       UNION ALL ${created('manufacturer', 'MPN')};
     CREATE OR REPLACE VIEW fake_listed_supplier_part AS
       SELECT pk, part, sku, supplier, supplier_name FROM fake_match_supplier_part
       UNION ALL ${created('supplier', 'SKU')};`,
  )
}

/** A seeded company part's detail: its list row without the details a list asks for. */
async function companyPartDetail(
  pool: Pool,
  response: ServerResponse,
  family: CompanyPartFamily,
  pk: string,
): Promise<boolean> {
  const { list, code, field } = COMPANY_PARTS[family]
  const created = await pool.query('SELECT 1 FROM fake_supported WHERE pk = $1 AND family = $2', [
    pk,
    family,
  ])
  if (created.rowCount) {
    return false
  }
  const row = (await pool.query(`SELECT * FROM ${list} WHERE pk = $1`, [pk])).rows[0]
  if (!row) {
    // The 404 of a missing manufacturer or supplier part is unrecorded.
    unmodelled(response, `${family}_part_missing`)
    return true
  }
  reply(response, 200, {
    pk: Number(row.pk),
    part: Number(row.part),
    [field]: row[code],
    [family]: Number(row[family]),
  })
  return true
}

/** The writes the owned fake's older handlers store, by the form each body takes. */
const OWNED_WRITES: (Route & { body: 'json' | 'form' | 'either' })[] = [
  {
    method: 'POST',
    path: /^\/api\/(part|parameter|company\/part\/manufacturer|company\/part|stock\/location)\/$/,
    body: 'json',
  },
  { method: 'POST', path: /^\/api\/company\/$/, body: 'either' },
  { method: 'PATCH', path: /^\/api\/part\/[1-9][0-9]*\/$/, body: 'form' },
  { method: 'PATCH', path: /^\/api\/parameter\/[1-9][0-9]*\/$/, body: 'json' },
]

/**
 * Whether an older handler could parse this write. `checkOwnedWrite` then judges its fields. Only
 * a Part create has a query: `?tags=true` (`sequence_part_tag_writes.json`).
 */
function ownedWriteParses(request: IncomingMessage, url: URL, bytes: Buffer) {
  const write = OWNED_WRITES.find((route) => routed([route], request.method, url.pathname))
  if (!write) {
    return true
  }
  const tagsQuery = url.pathname === '/api/part/' && url.search === '?tags=true'
  if (url.search !== '' && !tagsQuery) {
    return false
  }
  const contentType = String(request.headers['content-type'] ?? '')
  const form = contentType.startsWith('multipart/form-data')
  if (form !== (write.body === 'form') && write.body !== 'either') {
    return false
  }
  return form ? formParses(contentType, bytes) : objectBody(bytes) !== null
}

function formParses(contentType: string, bytes: Buffer) {
  try {
    multipartFields(contentType, bytes)
    return true
  } catch {
    return false
  }
}

/** Answers a `/5` request outside stock items; false leaves it to the `/4` behaviour. */
export async function fifthFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  bytes: Buffer,
  fault: string,
): Promise<boolean> {
  const catalogueList = routed(CATALOGUE_ROUTES, 'GET', url.pathname)
  if (request.method === 'GET' && catalogueList && fault === 'read_unavailable') {
    reply(response, 503, {})
    return true
  }
  if (await catalogueFakeRequest(pool, request, response, url, bytes, fault)) {
    return true
  }
  const part = /^\/api\/company\/part\/(manufacturer\/)?([1-9][0-9]*)\/$/.exec(url.pathname)
  if (request.method === 'GET' && part) {
    return companyPartDetail(pool, response, part[1] ? 'manufacturer' : 'supplier', part[2]!)
  }
  const listedModel = url.searchParams.get('model_type') ?? ''
  const attachmentList = request.method === 'GET' && url.pathname === '/api/attachment/'
  if (attachmentList && !LISTED_ATTACHMENT_MODELS.has(listedModel)) {
    unmodelled(response, 'attachment_list_model')
    return true
  }
  const partUpdate = /^\/api\/part\/([1-9][0-9]*)\/$/.exec(url.pathname)
  if (request.method === 'PATCH' && partUpdate && (await partDeleted(pool, partUpdate[1]!))) {
    // Before the body is judged, as `get_object` runs before validation.
    notFound(response, 'Part')
    return true
  }
  if (!ownedWriteParses(request, url, bytes)) {
    unmodelled(response, 'write_body')
    return true
  }
  return false
}

type Upload = ReturnType<typeof parseAttachmentMultipart>

/** An upload in the app's framing with a file name `/5` could send, or null. */
export function fifthUpload(bytes: Buffer, contentType: string): Upload | null {
  try {
    return parseAttachmentMultipart(bytes, contentType, FIFTH_FILES)
  } catch {
    return null
  }
}

async function attachmentTargetHeld(client: Client, modelType: string, pk: string) {
  if (modelType === 'company') {
    return companyHeld(client, pk)
  }
  const family = { manufacturerpart: 'manufacturer', supplierpart: 'supplier' }[modelType]
  if (family === undefined) {
    return false
  }
  const { list } = COMPANY_PARTS[family as CompanyPartFamily]
  return Boolean((await client.query(`SELECT 1 FROM ${list} WHERE pk = $1`, [pk])).rowCount)
}

/** Whether an attachment of this record, seeded or uploaded, has the file name already. */
async function fileNameTaken(client: Client, { modelType, modelId: pk, filename }: Upload) {
  const taken = await client.query(
    `SELECT 1 FROM fake_part_attachment WHERE model_type = $1 AND part = $2::text AND filename = $3
     UNION ALL
     SELECT 1 FROM fake_match_attachment
     WHERE model_type = $1 AND model_id::text = $2::text
       AND regexp_replace(attachment, '^.*/', '') = $3`,
    [modelType, pk, filename],
  )
  return Boolean(taken.rowCount)
}

/** Whether an upload's fields are ones the recordings or `docs/InvenTree API.yaml` cover. */
export function fifthUploadFields({ modelId: pk, comment, filename, mediaType, bytes }: Upload) {
  const extension = filename.split('.').at(-1)!
  return (
    FILE_TYPES[extension] === mediaType &&
    bytes.length > 0 &&
    modelId(pk) !== null &&
    plainName(comment, MAX_COMMENT_LENGTH)
  )
}

/**
 * Checks an upload's record and file name inside the transaction that stores it. The
 * `*_attachment_upload.json` recordings cover manufacturer parts, supplier parts, companies and
 * Parts; categories and locations are refused. InvenTree's storage renames a file whose name is
 * taken in a way the recordings don't show. Null stores the upload.
 */
export async function fifthUploadRefusal(client: Client, upload: Upload): Promise<Answer | null> {
  const { modelType, modelId: pk } = upload
  if (REFUSED_ATTACHMENT_MODELS.has(modelType)) {
    return { status: 400, body: { model_type: [`"${modelType}" is not a valid choice.`] } }
  }
  const anyRecord = ['part', 'stockitem'].includes(modelType)
  if (!anyRecord && !(await attachmentTargetHeld(client, modelType, pk))) {
    return unmodelledAnswer('attachment_target')
  }
  return (await fileNameTaken(client, upload)) ? unmodelledAnswer('attachment_name_taken') : null
}
