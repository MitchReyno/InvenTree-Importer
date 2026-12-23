import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import {
  CATALOGUE_ROUTES,
  catalogueFakeRequest,
  companyHeld,
  initializeCatalogueFake,
  templateRow,
  type TemplateRow,
} from './inventree-1.5.0-catalogue-fake.ts'
import {
  hasFields,
  objectBody,
  partDeleted,
  plainName,
  relatedPk,
  reply,
  routed,
  unmodelled,
  type Json,
  type Route,
} from './inventree-1.5.0-shared.ts'
import { initializeStockDetails } from './inventree-1.5.0-stock-details.ts'
import { FIFTH_FILES, parseAttachmentMultipart } from './part-attachment-fake.ts'

// What `/5` adds to the InvenTree 1.5.0 behaviour outside stock items: its routes, the parts a
// company makes or sells, parameter values and attachments on the new kinds of record.

/** `docs/InvenTree API.yaml`: `Parameter.data`. */
const MAX_PARAMETER_LENGTH = 500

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
           (made.body->>'${family}')::bigint,
           COALESCE(company.name, 'Company ' || (made.body->>'${family}'))
    FROM fake_supported made
    LEFT JOIN fake_known_company company ON company.pk = (made.body->>'${family}')::bigint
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

const COMPANY_PARTS = {
  manufacturer: { list: 'fake_listed_manufacturer_part', code: 'mpn', field: 'MPN' },
  supplier: { list: 'fake_listed_supplier_part', code: 'sku', field: 'SKU' },
} as const
type CompanyPartFamily = keyof typeof COMPANY_PARTS

/**
 * A manufacturer or supplier part create keeps the owned fake's reply. A repeat of an existing
 * one, or one on a deleted Part, is unrecorded.
 */
async function companyPartRefusal(pool: Pool, family: CompanyPartFamily, body: Json | null) {
  const { list, code, field } = COMPANY_PARTS[family]
  const part = relatedPk(body?.part)
  const company = relatedPk(body?.[family])
  if (!part || !company) {
    return `${family}_part_create_values`
  }
  if (await partDeleted(pool, part)) {
    return `${family}_part_on_deleted_part`
  }
  const twin = await pool.query(
    `SELECT 1 FROM ${list} WHERE part = $1 AND ${family} = $2 AND ${code} = $3`,
    [part, company, body![field]],
  )
  return twin.rowCount ? `${family}_part_repeated` : null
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

/**
 * Whether a template plainly takes a value. The refusal of one it doesn't take is unrecorded, and
 * so is whether a unit converts, so any value starting with a number passes a template with units.
 */
function valueTaken(template: TemplateRow, data: string) {
  if (template.checkbox) {
    return /^(true|false)$/i.test(data)
  }
  if (template.choices !== '') {
    return template.choices
      .split(',')
      .map((choice) => choice.trim())
      .includes(data)
  }
  return template.units === '' || /^[+-]?[0-9]/.test(data)
}

async function templateTakes(pool: Pool, template: string | null, data: unknown) {
  const row = template === null ? undefined : await templateRow(pool, template)
  return !row || (typeof data === 'string' && valueTaken(row, data))
}

/** `sequence_parameter_update.json` sent the value alone. */
async function parameterPatchRefusal(pool: Pool, pk: string, body: Json | null) {
  if (!body || !hasFields(body, ['data']) || !plainName(body.data, MAX_PARAMETER_LENGTH)) {
    return 'parameter_update_fields'
  }
  const held = await pool.query(
    `SELECT template::text FROM fake_match_parameter WHERE pk = $1
     UNION ALL
     SELECT body->>'template' FROM fake_supported WHERE pk = $1 AND family = 'parameter'`,
    [pk],
  )
  const template = (held.rows[0]?.template ?? null) as string | null
  return (await templateTakes(pool, template, body.data)) ? null : 'parameter_value'
}

/** Why a request the owned fake would answer isn't one the recordings cover, or null. */
async function ownedRouteRefusal(pool: Pool, method: string, path: string, bytes: Buffer) {
  if (method === 'POST' && path === '/api/company/part/manufacturer/') {
    return companyPartRefusal(pool, 'manufacturer', objectBody(bytes))
  }
  if (method === 'POST' && path === '/api/company/part/') {
    return companyPartRefusal(pool, 'supplier', objectBody(bytes))
  }
  if (method === 'POST' && path === '/api/parameter/') {
    const body = objectBody(bytes)
    const taken = await templateTakes(pool, relatedPk(body?.template), body?.data)
    return taken ? null : 'parameter_value'
  }
  const parameter = /^\/api\/parameter\/([1-9][0-9]*)\/$/.exec(path)
  if (method === 'PATCH' && parameter) {
    return parameterPatchRefusal(pool, parameter[1]!, objectBody(bytes))
  }
  return null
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
  const refusal = await ownedRouteRefusal(pool, request.method ?? '', url.pathname, bytes)
  if (refusal) {
    unmodelled(response, refusal)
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

async function companyPartHeld(pool: Pool, family: CompanyPartFamily, pk: string) {
  const found = await pool.query(`SELECT 1 FROM ${COMPANY_PARTS[family].list} WHERE pk = $1`, [pk])
  return Boolean(found.rowCount)
}

async function attachmentTargetHeld(pool: Pool, modelType: string, pk: string) {
  if (relatedPk(pk) === null) {
    return false
  }
  if (modelType === 'manufacturerpart') {
    return companyPartHeld(pool, 'manufacturer', pk)
  }
  if (modelType === 'supplierpart') {
    return companyPartHeld(pool, 'supplier', pk)
  }
  return modelType === 'company' && companyHeld(pool, pk)
}

/**
 * Checks an upload the `/4` behaviour doesn't take by itself. `*_attachment_upload.json` record
 * manufacturer parts, supplier parts, companies and Parts; categories and locations are refused.
 * InvenTree's storage renames a file whose name is taken, and refuses an empty one, in ways the
 * recordings don't show. Returns the refused body, why it isn't modelled, or null to store it.
 */
export async function fifthUploadRefusal(
  pool: Pool,
  upload: Upload,
): Promise<{ refused: Json } | { unmodelled: string } | null> {
  const { modelType, modelId, filename } = upload
  const extension = filename.split('.').at(-1)!
  if (FILE_TYPES[extension] !== upload.mediaType || upload.bytes.length === 0) {
    return { unmodelled: 'attachment_file' }
  }
  if (REFUSED_ATTACHMENT_MODELS.has(modelType)) {
    return { refused: { model_type: [`"${modelType}" is not a valid choice.`] } }
  }
  const held = ['part', 'stockitem'].includes(modelType)
  if (!held && !(await attachmentTargetHeld(pool, modelType, modelId))) {
    return { unmodelled: 'attachment_target' }
  }
  const taken = await pool.query(
    'SELECT 1 FROM fake_part_attachment WHERE model_type = $1 AND part = $2 AND filename = $3',
    [modelType, modelId, filename],
  )
  return taken.rowCount ? { unmodelled: 'attachment_name_taken' } : null
}
