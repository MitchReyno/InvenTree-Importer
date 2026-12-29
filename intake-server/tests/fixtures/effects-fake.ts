import { initializePartAttachmentFake, partAttachmentFakeRequest } from './part-attachment-fake.ts'
import { fullPart, unpurchaseablePart } from './inventory-match-lists.ts'
import { ownRecordExists } from './inventree-1.5.0-fake.ts'
import {
  answer,
  FIRST_PKS,
  IMAGE_REFUSED,
  locationDeleted,
  missingPk,
  notFound,
  partDeleted,
  type FakeBehaviour,
} from './inventree-1.5.0-shared.ts'
import { companiesNamed } from './inventree-1.5.0-pickers.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { createHash } from 'node:crypto'

// Records with distinct shapes for record-edit tests; every other pk keeps the defaults.
const CATEGORY_NAMES: Record<string, string> = { '82': 'Capacitors' }
const TEMPLATE_NAMES: Record<string, string> = { '202': 'Resistor type' }
const CATEGORY_PARAMETERS: Record<string, { category: string; template: string }> = {
  '311': { category: '81', template: '202' },
  '312': { category: '82', template: '201' },
  '313': { category: '82', template: '202' },
}
const COMPANY_ROLES: Record<string, { is_manufacturer: boolean; is_supplier: boolean }> = {
  '601': { is_manufacturer: true, is_supplier: false },
  '602': { is_manufacturer: false, is_supplier: true },
}

/**
 * Names the detail reads give records no test seeded. The `/5` lists don't hold those records, so
 * the `/5` creates refuse to say whether such a name is free.
 */
export const UNSEEDED_NAMES = {
  category: ['Resistors', ...Object.values(CATEGORY_NAMES)],
  template: ['Resistance', ...Object.values(TEMPLATE_NAMES)],
  company: /^Company [1-9][0-9]*$/,
}

/** What a catalogue detail read answers for a record no test seeded. */
export function unseededCatalogue(family: string, pk: string): Record<string, unknown> {
  if (family === 'part/category') {
    const name = CATEGORY_NAMES[pk] ?? 'Resistors'
    return { pk, name, description: '', parent: null, pathstring: name, structural: false }
  }
  if (family === 'parameter/template') {
    const name = TEMPLATE_NAMES[pk] ?? 'Resistance'
    // The rules `template_create_plain.json` recorded for a template that restricts nothing.
    const rules = { units: '', choices: '', checkbox: false, selectionlist: null }
    return { pk, name, model_type: 'part.part', enabled: true, ...rules }
  }
  if (family === 'part/category/parameters') {
    const link = CATEGORY_PARAMETERS[pk] ?? { category: '81', template: '201' }
    return { pk, ...link, default_value: '' }
  }
  const roles = COMPANY_ROLES[pk] ?? { is_manufacturer: true, is_supplier: true }
  return { pk, name: `Company ${pk}`, ...roles }
}

export async function initializeEffectsFake(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS fake_part(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.part}) PRIMARY KEY,request_id bigint NOT NULL REFERENCES fake_request(id),body jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS fake_supported(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.supported}) PRIMARY KEY,family text NOT NULL,request_id bigint NOT NULL REFERENCES fake_request(id),body jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS fake_part_image(path text PRIMARY KEY,part text NOT NULL,bytes bytea NOT NULL);
  CREATE TABLE IF NOT EXISTS fake_record(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.record}) PRIMARY KEY,family text NOT NULL CHECK(family IN ('location','company')),request_id bigint NOT NULL REFERENCES fake_request(id),body jsonb NOT NULL,image_sha256 text);
  CREATE TABLE IF NOT EXISTS fake_deleted_part(pk text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS fake_deleted_location(pk text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS fake_part_default(part text PRIMARY KEY,location text NOT NULL);`)
  await initializePartAttachmentFake(pool)
}

/** Version1.5.0-shaped catalogue/effect fields; this remains an owned fake, not compatibility proof. */
export async function effectsFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
  fault: string,
  requestId: string,
  behaviour: FakeBehaviour = 'owned-fake',
): Promise<boolean> {
  if (await partAttachmentFakeRequest(pool, request, response, bytes, fault, requestId)) {
    return true
  }
  const url = new URL(request.url ?? '/', 'http://effects-fake.invalid')
  const path = url.pathname
  // InvenTree's optional `tags` serializer field exists only when the request opts in with ?tags=true.
  const tagsField = url.searchParams.get('tags') === 'true'
  response.setHeader('content-type', 'application/json')
  const detail = /^\/api\/part\/([1-9][0-9]*)\/$/.exec(path)
  if (detail && (await partDeleted(pool, detail[1]))) {
    // Both behaviours answer a deleted Part as recorded, since recovery settles only on that shape.
    notFound(response, 'Part')
    return true
  }
  const location = /^\/api\/stock\/location\/([1-9][0-9]*)\/$/.exec(path)
  if (location && (await locationDeleted(pool, location[1]))) {
    notFound(response, 'StockLocation')
    return true
  }
  if (await recordFakeRequest(pool, request, response, path, bytes, fault, requestId)) {
    return true
  }
  if (await updateFakeRequest(pool, request, response, path, bytes, fault)) {
    return true
  }
  const catalogue =
    /^\/api\/(part\/category|parameter\/template|part\/category\/parameters|company)\/([1-9][0-9]*)\/$/.exec(
      path,
    )
  if (request.method === 'GET' && catalogue) {
    const family = catalogue[1]
    const pk = catalogue[2]
    if (
      fault === 'mapping_unavailable' ||
      (fault === 'parameter_read_unavailable' && family === 'parameter/template')
    ) {
      response.writeHead(503).end('{}')
      return true
    }
    const body = unseededCatalogue(family, pk)
    if (fault === 'mapping_incomplete' && family === 'parameter/template') {
      response.end(JSON.stringify({ pk, name: 'Resistance' }))
      return true
    }
    response.end(JSON.stringify(body))
    return true
  }
  const partImage = /^\/media\/part_images\/[a-z0-9-]+\.png$/.exec(path)
  if (request.method === 'GET' && partImage) {
    const row = (await pool.query('SELECT bytes FROM fake_part_image WHERE path=$1', [path]))
      .rows[0]
    if (!row) {
      response.writeHead(404).end('{}')
      return true
    }
    response.writeHead(200, { 'content-type': 'image/png' })
    response.end(fault === 'part_image_wrong_content' ? Buffer.from('another image') : row.bytes)
    return true
  }
  const part = /^\/api\/part\/([1-9][0-9]*)\/$/.exec(path)
  if (request.method === 'GET' && part) {
    const row = (await pool.query('SELECT pk,body FROM fake_part WHERE pk=$1', [part[1]])).rows[0]
    if (!row) {
      return false
    }
    const { tags, ...fields } = row.body
    // `part_read.json`: 1.5.0 answers PKs as numbers, which Match's reads insist on.
    const unsent = { description: '', category: null, image: null, active: true, variant_of: null }
    const whole =
      behaviour === 'inventree-1.5.0'
        ? {
            ...fullPart({ ...unsent, ...fields, ipn: fields.IPN, pk: row.pk }),
            purchaseable: !(await unpurchaseablePart(pool, String(row.pk))),
          }
        : {}
    response.end(
      JSON.stringify({
        pk: row.pk,
        image: null,
        ...fields,
        ...whole,
        ...(tagsField ? { tags: tags ?? [] } : {}),
      }),
    )
    return true
  }
  const endpoints = {
    '/api/part/': 'part',
    '/api/parameter/': 'parameter',
    '/api/company/part/manufacturer/': 'manufacturer',
    '/api/company/part/': 'supplier',
  } as const
  const family = endpoints[path as keyof typeof endpoints]
  if (request.method === 'POST' && family) {
    if (fault === 'reject_parameter' && family === 'parameter') {
      response.statusCode = 400
      response.end(JSON.stringify({ data: ['Enter a valid value.'] }))
      return true
    }
    if (fault === 'forbid_parameter' && family === 'parameter') {
      response.statusCode = 403
      response.end(JSON.stringify({ detail: 'You do not have permission.' }))
      return true
    }
    const requested = JSON.parse(bytes.toString('utf8'))
    if (family === 'manufacturer' || family === 'supplier') {
      const refusal = await missingRelation(pool, requested)
      if (refusal) {
        response.writeHead(400).end(JSON.stringify(refusal))
        return true
      }
    }
    const { tags: _ignoredTags, ...withoutTags } = requested
    // `sequence_part_tag_writes.json`: 1.5.0 stores and echoes a Part's tags with or without
    // ?tags=true; the owned fake keeps them only when the request opts in.
    const partTags = tagsField || behaviour === 'inventree-1.5.0'
    const sent = family === 'part' && !partTags ? withoutTags : requested
    // `parameter_create.json`: 1.5.0 reads a parameter's model back as its dotted content type.
    const dotted = behaviour === 'inventree-1.5.0' && family === 'parameter'
    const body = dotted ? { ...sent, model_type: 'part.part' } : sent
    const row =
      family === 'part'
        ? (
            await pool.query('INSERT INTO fake_part(request_id,body) VALUES($1,$2) RETURNING pk', [
              requestId,
              body,
            ])
          ).rows[0]
        : (
            await pool.query(
              'INSERT INTO fake_supported(family,request_id,body) VALUES($1,$2,$3) RETURNING pk',
              [family, requestId, body],
            )
          ).rows[0]
    if (fault === 'fail_parameter_after_part' && family === 'part') {
      await pool.query("UPDATE fake_control SET fault='parameter_read_unavailable' WHERE id=1")
    }
    if (fault === 'part_drop_response' && family === 'part') {
      response.destroy()
      return true
    }
    if (fault === 'parameter_fill_drop' && family === 'parameter') {
      response.destroy()
      return true
    }
    response.statusCode = 201
    if (fault === 'part_multiple' && family === 'part') {
      response.end(JSON.stringify([{ pk: row.pk }, { pk: '7777' }, { pk: 'invalid' }]))
      return true
    }
    if (
      // `part_malformed`, `parameter_malformed`, `manufacturer_malformed`, `supplier_malformed`
      fault === `${family}_malformed`
    ) {
      response.end(JSON.stringify({ pk: row.pk }))
      return true
    }
    if (family === 'part') {
      const { tags, ...fields } = body
      response.end(
        JSON.stringify({ pk: row.pk, ...fields, ...(partTags ? { tags: tags ?? [] } : {}) }),
      )
      return true
    }
    response.end(JSON.stringify({ pk: row.pk, ...body }))
    return true
  }
  const effect =
    /^\/api\/(parameter|company\/part\/manufacturer|company\/part)\/([1-9][0-9]*)\/$/.exec(path)
  if (request.method === 'GET' && effect && effect[1] === 'parameter') {
    const seeded = await seededParameter(pool, effect[2])
    if (seeded) {
      response.end(JSON.stringify(onAnotherPart(seeded, fault)))
      return true
    }
  }
  if (request.method === 'GET' && effect) {
    const family =
      effect[1] === 'parameter'
        ? 'parameter'
        : effect[1] === 'company/part/manufacturer'
          ? 'manufacturer'
          : 'supplier'
    const row = (
      await pool.query('SELECT pk,body FROM fake_supported WHERE pk=$1 AND family=$2', [
        effect[2],
        family,
      ])
    ).rows[0]
    if (!row) {
      notFound(response, SUPPORTED_MODELS[family])
      return true
    }
    response.end(JSON.stringify({ pk: row.pk, ...row.body }))
    return true
  }
  return false
}

const SUPPORTED_MODELS = {
  parameter: 'Parameter',
  manufacturer: 'ManufacturerPart',
  supplier: 'SupplierPart',
} as const

/**
 * The refusal of a manufacturer or supplier Part naming a deleted Part or manufacturer Part. Both
 * are related fields of their serializers (company/serializers.py), so DRF's
 * `PrimaryKeyRelatedField` finds no such row (rest_framework/relations.py; not recorded).
 */
async function missingRelation(
  pool: Pool,
  { part, manufacturer_part: maker }: { part: string; manufacturer_part?: string | null },
) {
  if (await partDeleted(pool, part)) {
    return { part: [missingPk(part)] }
  }
  if (maker && !(await ownRecordExists(pool, 'manufacturer', maker))) {
    return { manufacturer_part: [missingPk(maker)] }
  }
  return null
}

/** A Match-seeded parameter row in InvenTree's generic parameter shape. */
async function seededParameter(pool: Pool, pk: string) {
  const exists = await pool.query("SELECT to_regclass('public.fake_match_parameter') AS relation")
  if (!exists.rows[0].relation) {
    return null
  }
  const row = (await pool.query('SELECT * FROM fake_match_parameter WHERE pk=$1', [pk])).rows[0]
  return row
    ? {
        pk: Number(row.pk),
        template: Number(row.template),
        // InvenTree's serializer names the model by its content type; seeds may say `part`.
        model_type: row.model_type === 'part' ? 'part.part' : row.model_type,
        model_id: Number(row.model_id),
        data: row.data,
      }
    : null
}

/**
 * PATCH of a Part's image (multipart, as InvenTree's Part detail accepts) or a parameter's value
 * (JSON). Seeded Match rows and rows the effects created are both updated in place.
 */
async function updateFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  bytes: Buffer,
  fault: string,
) {
  if (request.method !== 'PATCH') {
    return false
  }
  const part = /^\/api\/part\/([1-9][0-9]*)\/$/.exec(path)
  if (part) {
    const { image } = multipartFields(String(request.headers['content-type'] ?? ''), bytes)
    if (!image) {
      response.writeHead(400).end('{}')
      return true
    }
    if (fault === 'reject_part_image') {
      response.writeHead(400).end(JSON.stringify(IMAGE_REFUSED))
      return true
    }
    const digest = createHash('sha256').update(image).digest('hex').slice(0, 16)
    const url = `/media/part_images/bench-${part[1]}-${digest}.png`
    await pool.query(
      'INSERT INTO fake_part_image(path,part,bytes) VALUES($1,$2,$3) ON CONFLICT (path) DO NOTHING',
      [url, part[1], image],
    )
    const seeded = await pool.query(
      'UPDATE fake_match_part SET image=$2 WHERE pk=$1 RETURNING pk,name',
      [part[1], url],
    )
    const created = seeded.rowCount
      ? null
      : await pool.query(
          `UPDATE fake_part SET body=body || jsonb_build_object('image',$2::text) WHERE pk=$1 RETURNING pk,body`,
          [part[1], url],
        )
    if (!seeded.rowCount && !created?.rowCount) {
      response.writeHead(404).end('{}')
      return true
    }
    if (fault === 'part_image_drop') {
      response.destroy()
      return true
    }
    const name = seeded.rows[0]?.name ?? created!.rows[0].body.name
    response.writeHead(200).end(JSON.stringify({ pk: Number(part[1]), name, image: url }))
    return true
  }
  const parameter = /^\/api\/parameter\/([1-9][0-9]*)\/$/.exec(path)
  if (parameter) {
    if (fault === 'reject_parameter') {
      response.writeHead(400).end(JSON.stringify({ data: ['Enter a valid value.'] }))
      return true
    }
    const { data } = JSON.parse(bytes.toString('utf8')) as { data: string }
    const updated = await pool.query('UPDATE fake_match_parameter SET data=$2 WHERE pk=$1', [
      parameter[1],
      data,
    ])
    const created = updated.rowCount
      ? null
      : await pool.query(
          `UPDATE fake_supported SET body=body || jsonb_build_object('data',$2::text)
           WHERE pk=$1 AND family='parameter' RETURNING pk,body`,
          [parameter[1], data],
        )
    if (fault === 'parameter_fill_drop') {
      response.destroy()
      return true
    }
    const row = created?.rows[0]
      ? { pk: created.rows[0].pk, ...created.rows[0].body }
      : await seededParameter(pool, parameter[1])
    if (!row) {
      notFound(response, 'Parameter')
      return true
    }
    response.writeHead(200).end(JSON.stringify(onAnotherPart(row, fault)))
    return true
  }
  return false
}

/** `parameter_wrong_part` answers a parameter row as if it belonged to Part 145. */
function onAnotherPart(row: Record<string, unknown>, fault: string) {
  return fault === 'parameter_wrong_part' ? { ...row, model_id: 145 } : row
}

/** Minimal multipart reader for the owned fake: text fields plus one `image` file. */
function multipartFields(contentType: string, bytes: Buffer) {
  const boundary = /boundary=(bench-[a-f0-9-]+)$/.exec(contentType)?.[1]
  if (!boundary) {
    throw new Error('fake_multipart_invalid')
  }
  const fields: Record<string, string> = {}
  let image: Buffer | null = null
  const marker = Buffer.from(`--${boundary}`)
  let start = bytes.indexOf(marker) + marker.length
  while (start > marker.length - 1) {
    const end = bytes.indexOf(marker, start)
    if (end < 0) {
      break
    }
    const part = bytes.subarray(start + 2, end - 2)
    const split = part.indexOf('\r\n\r\n')
    const headers = part.subarray(0, split).toString('utf8')
    const value = part.subarray(split + 4)
    const name = /name="([^"]+)"/.exec(headers)?.[1]
    if (name === 'image') {
      image = Buffer.from(value)
    } else if (name) {
      fields[name] = value.toString('utf8')
    }
    start = end + marker.length
  }
  return { fields, image }
}

async function recordFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  bytes: Buffer,
  fault: string,
  requestId: string,
) {
  const created = /^\/api\/(stock\/location|company)\/([1-9][0-9]*)\/$/.exec(path)
  if (request.method === 'GET' && created) {
    const family = created[1] === 'company' ? 'company' : 'location'
    const row = (
      await pool.query('SELECT pk,body FROM fake_record WHERE pk=$1 AND family=$2', [
        created[2],
        family,
      ])
    ).rows[0]
    if (!row && BigInt(created[2]) < BigInt(FIRST_PKS.record)) {
      return false
    }
    if (!row) {
      notFound(response, family === 'company' ? 'Company' : 'StockLocation')
      return true
    }
    response.end(JSON.stringify({ pk: row.pk, ...row.body }))
    return true
  }
  const { searchParams: query } = new URL(request.url ?? '/', 'http://effects-fake.invalid')
  if (request.method === 'GET' && path === '/api/company/' && query.has('name')) {
    answer(response, await companiesNamed({ client: pool, request, query, fault }))
    return true
  }
  const family =
    path === '/api/stock/location/' ? 'location' : path === '/api/company/' ? 'company' : null
  if (request.method !== 'POST' || !family) {
    return false
  }
  let body: Record<string, unknown>
  let imageDigest: string | null = null
  const contentType = String(request.headers['content-type'] ?? '')
  if (contentType.startsWith('multipart/form-data')) {
    const { fields, image } = multipartFields(contentType, bytes)
    imageDigest = image ? createHash('sha256').update(image).digest('hex') : null
    body = {
      ...fields,
      is_supplier: fields.is_supplier === 'true',
      is_manufacturer: fields.is_manufacturer === 'true',
    }
  } else {
    body = JSON.parse(bytes.toString('utf8'))
  }
  const row = (
    await pool.query(
      'INSERT INTO fake_record(family,request_id,body,image_sha256) VALUES($1,$2,$3,$4) RETURNING pk',
      [family, requestId, body, imageDigest],
    )
  ).rows[0]
  if (imageDigest) {
    body = { ...body, image: `/media/company_images/bench-${row.pk}.img` }
    await pool.query('UPDATE fake_record SET body=$2 WHERE pk=$1', [row.pk, body])
  }
  if (fault === 'record_drop_response') {
    response.destroy()
    return true
  }
  response.statusCode = 201
  if (fault === 'record_multiple') {
    response.end(JSON.stringify([{ pk: row.pk }, { pk: '7777' }]))
    return true
  }
  if (fault === 'record_without_image') {
    const { image: _image, ...fields } = body
    response.end(JSON.stringify({ pk: row.pk, ...fields }))
    return true
  }
  if (fault === 'record_malformed') {
    response.end(JSON.stringify({ pk: row.pk }))
    return true
  }
  response.end(JSON.stringify({ pk: row.pk, ...body }))
  return true
}
