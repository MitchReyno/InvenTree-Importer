import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { FIRST_RECORD_PK, multipartFields, UNSEEDED_NAMES } from './effects-fake.ts'
import {
  hasFields,
  objectBody,
  pageLinks,
  plainName,
  plainText,
  recorded,
  relatedPk,
  reply,
  textLength,
  unmodelled,
  without,
  type Json,
  type Route,
} from './inventree-1.5.0-shared.ts'

// Category, parameter template, category-template link and company requests of `/5`, answered from
// the recordings. A record a test wants InvenTree to hold already is seeded: categories and links
// through `fake.seedMatch`, templates and companies through `fake.seedCatalogue`.

type Client = { query: Pool['query'] }

/** Records these creates make start here, and are served only from stored rows. */
export const FIRST_CATALOGUE_PK = 14001

const CATEGORY_CREATED = recorded('category_create_top_level')
const CATEGORY_DUPLICATE = recorded('category_create_duplicate_under_parent')
/** `category_list_for_parent.json`'s row, without the count of the category's Parts. */
const CATEGORY_LISTED = without(firstListed('category_list_for_parent'), ['part_count'])
const TEMPLATE_CREATED = recorded('template_create_plain')
const TEMPLATE_DUPLICATE = recorded('template_create_duplicate_name')
const TEMPLATE_DUPLICATE_OTHER_CASE = recorded('template_create_duplicate_name_other_case')
const TEMPLATE_UNITS_INVALID = recorded('template_create_units_invalid')
const TEMPLATE_CHECKBOX_UNITS = recorded('template_create_checkbox_with_units')
const LINK_CREATED = recorded('category_parameter_create')
const LINK_DUPLICATE = recorded('category_parameter_create_duplicate')
const COMPANY_CREATED = recorded('manufacturer_create')
const COMPANY_DUPLICATE = recorded('manufacturer_create_duplicate_name')
/** `company_list_by_name.json`'s row, without the counts of the company's parts. */
const COMPANY_LISTED = without(firstListed('company_list_by_name'), [
  'parts_supplied',
  'parts_manufactured',
])

const MAX_UNITS_LENGTH = 25
const MAX_CHOICES_LENGTH = 5000

export const CATALOGUE_ROUTES: Route[] = [
  { method: 'GET', path: /^\/api\/(part\/category|parameter\/template|company)\/$/ },
  { method: 'POST', path: /^\/api\/(part\/category|parameter\/template)\/$/ },
  { method: 'POST', path: /^\/api\/part\/category\/parameters\/$/ },
]

export interface CatalogueRecords {
  templates?: { pk: number; name: string; units?: string; choices?: string; checkbox?: boolean }[]
  companies?: {
    pk: number
    name: string
    is_manufacturer: boolean
    is_supplier: boolean
    email?: string
  }[]
}

interface CategoryRow {
  pk: string
  name: string
  parent: string | null
}

export interface TemplateRow {
  pk: string
  name: string
  units: string
  choices: string
  checkbox: boolean
}

interface CompanyRow {
  pk: string
  name: string
  description: string
  email: string
  image: string | null
  is_manufacturer: boolean
  is_supplier: boolean
}

function firstListed(name: string): Json {
  return (recorded(name).results as Json[])[0]!
}

/**
 * Categories and links are kept in Match's tables, which its lists and category reads use. A
 * company created through the owned fake's `/3` route is in `fake_record`; the view joins both.
 */
export async function initializeCatalogueFake(pool: Pool) {
  await pool.query(
    `CREATE SEQUENCE IF NOT EXISTS fake_catalogue_pk START WITH ${FIRST_CATALOGUE_PK};
     CREATE TABLE IF NOT EXISTS fake_template (
       pk bigint PRIMARY KEY,
       name text NOT NULL,
       units text NOT NULL DEFAULT '',
       choices text NOT NULL DEFAULT '',
       checkbox boolean NOT NULL DEFAULT false
     );
     CREATE TABLE IF NOT EXISTS fake_company (
       pk bigint PRIMARY KEY,
       name text NOT NULL,
       email text NOT NULL DEFAULT '',
       is_manufacturer boolean NOT NULL,
       is_supplier boolean NOT NULL
     );
     CREATE OR REPLACE VIEW fake_known_company AS
       SELECT pk, name, '' AS description, email, NULL::text AS image,
              is_manufacturer, is_supplier
       FROM fake_company
       UNION ALL
       SELECT pk, body->>'name', COALESCE(body->>'description', ''), '', body->>'image',
              COALESCE((body->>'is_manufacturer')::boolean, false),
              COALESCE((body->>'is_supplier')::boolean, false)
       FROM fake_record WHERE family = 'company';`,
  )
}

export async function seedCatalogue(pool: Pool, records: CatalogueRecords) {
  await transaction(pool, async (client) => {
    for (const row of records.templates ?? []) {
      await client.query(
        `INSERT INTO fake_template (pk, name, units, choices, checkbox)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.pk, row.name, row.units ?? '', row.choices ?? '', row.checkbox ?? false],
      )
    }
    for (const row of records.companies ?? []) {
      await client.query(
        `INSERT INTO fake_company (pk, name, email, is_manufacturer, is_supplier)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.pk, row.name, row.email ?? '', row.is_manufacturer, row.is_supplier],
      )
    }
  })
}

type Outcome = { created: Json } | { refused: Json } | { unmodelled: string }

/** Serialises catalogue creates, so a uniqueness check holds until its insert commits. */
async function lockCatalogue(client: Client) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('inventree-fake-catalogue', 0))",
  )
}

async function nextPk(client: Client) {
  const result = await client.query("SELECT nextval('fake_catalogue_pk') AS pk")
  return result.rows[0].pk as string
}

/** Runs one create, then answers it, or loses the reply under `lostFault`. */
async function create(
  pool: Pool,
  response: ServerResponse,
  fault: string,
  lostFault: string,
  run: (client: Client) => Promise<Outcome>,
) {
  const outcome = await transaction(pool, async (client) => {
    await lockCatalogue(client)
    return run(client)
  })
  if ('unmodelled' in outcome) {
    unmodelled(response, outcome.unmodelled)
  } else if (fault === lostFault) {
    response.destroy()
  } else if ('refused' in outcome) {
    reply(response, 400, outcome.refused)
  } else {
    reply(response, 201, outcome.created)
  }
}

async function categoryPath(client: Client, pk: string): Promise<CategoryRow[]> {
  const result = await client.query(
    `WITH RECURSIVE lineage AS (
       SELECT pk, name, parent, 0 AS depth FROM fake_match_category WHERE pk = $1
       UNION ALL
       SELECT above.pk, above.name, above.parent, lineage.depth + 1
       FROM fake_match_category above JOIN lineage ON above.pk = lineage.parent
     )
     SELECT pk, name, parent FROM lineage ORDER BY depth DESC`,
    [pk],
  )
  return result.rows as CategoryRow[]
}

/** The fields a category's own row and place in the tree set, in every recorded reply. */
function categoryFields(path: CategoryRow[]): Json {
  const own = path.at(-1)!
  return {
    pk: Number(own.pk),
    name: own.name,
    level: path.length - 1,
    parent: own.parent === null ? null : Number(own.parent),
    pathstring: path.map((row) => row.name).join('/'),
  }
}

/**
 * `category_create_*.json`: a name is refused only under the same parent and in the same case,
 * and the top level counts as a parent.
 */
async function createCategory(client: Client, body: Json | null): Promise<Outcome> {
  if (!body || !hasFields(body, ['name'], ['parent'])) {
    return { unmodelled: 'category_create_fields' }
  }
  const { name } = body
  const parent = 'parent' in body ? relatedPk(body.parent) : null
  // `pathstring` joins names with "/", so a name holding one is unrecorded.
  if (!plainName(name) || name.includes('/') || ('parent' in body && parent === null)) {
    return { unmodelled: 'category_create_values' }
  }
  const above = parent === null ? [] : await categoryPath(client, parent)
  if (parent !== null && above.length === 0) {
    return { unmodelled: 'category_parent_unseeded' }
  }
  const twin = await client.query(
    'SELECT 1 FROM fake_match_category WHERE name = $1 AND parent IS NOT DISTINCT FROM $2::bigint',
    [name, parent],
  )
  if (twin.rowCount) {
    return { refused: CATEGORY_DUPLICATE }
  }
  if (UNSEEDED_NAMES.category.includes(name)) {
    return { unmodelled: 'category_name_unseeded' }
  }
  const pk = await nextPk(client)
  await client.query('INSERT INTO fake_match_category (pk, name, parent) VALUES ($1, $2, $3)', [
    pk,
    name,
    parent,
  ])
  const path = [...above, { pk, name, parent }]
  return {
    created: {
      ...CATEGORY_CREATED,
      ...categoryFields(path),
      path: path.map((row) => ({ pk: Number(row.pk), name: row.name })),
    },
  }
}

export function templateFields(row: TemplateRow): Json {
  return {
    ...TEMPLATE_CREATED,
    pk: Number(row.pk),
    name: row.name,
    units: row.units,
    choices: row.choices,
    checkbox: row.checkbox,
  }
}

/** The recorded refusal of a template's units, or null for units that were accepted. */
function unitsOutcome(units: string, checkbox: boolean): Outcome | null {
  if (checkbox) {
    // `template_create_checkbox_with_units.json` sent volts; other real units are taken alike.
    return ['V', 'ohm'].includes(units)
      ? { refused: TEMPLATE_CHECKBOX_UNITS }
      : { unmodelled: 'template_checkbox_units' }
  }
  if (units === 'bogons') {
    return { refused: TEMPLATE_UNITS_INVALID }
  }
  return units === 'ohm' ? null : { unmodelled: 'template_units' }
}

/**
 * `template_create_*.json`: a name is unique in any case, with a wording for each clash. Which
 * units the server knows is recorded only for `ohm`, `V` and `bogons`.
 */
async function createTemplate(client: Client, body: Json | null): Promise<Outcome> {
  if (!body || !hasFields(body, ['name'], ['units', 'choices', 'checkbox'])) {
    return { unmodelled: 'template_create_fields' }
  }
  const { name, units, choices } = body
  const valuesModelled =
    plainName(name) &&
    (units === undefined || plainName(units, MAX_UNITS_LENGTH)) &&
    (choices === undefined || (plainText(choices) && textLength(choices) <= MAX_CHOICES_LENGTH)) &&
    (body.checkbox === undefined || body.checkbox === true)
  const checkbox = body.checkbox === true
  if (!valuesModelled || (choices !== undefined && (units !== undefined || checkbox))) {
    return { unmodelled: 'template_create_values' }
  }
  const same = await client.query(
    'SELECT name FROM fake_template WHERE upper(name) = upper($1) ORDER BY (name = $1) DESC',
    [name],
  )
  const unitsRefused = units === undefined ? null : unitsOutcome(units as string, checkbox)
  if (same.rowCount && unitsRefused) {
    return { unmodelled: 'template_name_and_units_refused' }
  }
  if (unitsRefused) {
    return unitsRefused
  }
  if (same.rowCount) {
    const exact = same.rows[0].name === name
    return { refused: exact ? TEMPLATE_DUPLICATE : TEMPLATE_DUPLICATE_OTHER_CASE }
  }
  const unseeded = UNSEEDED_NAMES.template.map((known) => known.toUpperCase())
  if (unseeded.includes((name as string).toUpperCase())) {
    return { unmodelled: 'template_name_unseeded' }
  }
  const row: TemplateRow = {
    pk: await nextPk(client),
    name: name as string,
    units: (units ?? '') as string,
    choices: (choices ?? '') as string,
    checkbox,
  }
  await client.query(
    'INSERT INTO fake_template (pk, name, units, choices, checkbox) VALUES ($1, $2, $3, $4, $5)',
    [row.pk, row.name, row.units, row.choices, row.checkbox],
  )
  return { created: templateFields(row) }
}

export async function templateRow(client: Client, pk: string): Promise<TemplateRow | undefined> {
  const result = await client.query('SELECT * FROM fake_template WHERE pk = $1', [pk])
  return result.rows[0] as TemplateRow | undefined
}

/** A link's reply, or null when its category or template isn't held here to describe. */
async function linkFields(
  client: Client,
  link: { pk: string; category: string; template: string; default_value: string | null },
): Promise<Json | null> {
  const path = await categoryPath(client, link.category)
  const template = await templateRow(client, link.template)
  if (path.length === 0 || !template) {
    return null
  }
  return {
    ...LINK_CREATED,
    pk: Number(link.pk),
    category: Number(link.category),
    category_detail: { ...(LINK_CREATED.category_detail as Json), ...categoryFields(path) },
    template: Number(link.template),
    template_detail: templateFields(template),
    default_value: link.default_value ?? '',
  }
}

/** `category_parameter_create.json` and `category_parameter_create_duplicate.json`. */
async function createLink(client: Client, body: Json | null): Promise<Outcome> {
  const category = relatedPk(body?.category)
  const template = relatedPk(body?.template)
  if (!body || !hasFields(body, ['category', 'template']) || !category || !template) {
    return { unmodelled: 'category_link_fields' }
  }
  const twin = await client.query(
    'SELECT 1 FROM fake_match_category_parameter WHERE category = $1 AND template = $2',
    [category, template],
  )
  if (twin.rowCount) {
    return { refused: LINK_DUPLICATE }
  }
  const link = { pk: await nextPk(client), category, template, default_value: '' }
  const created = await linkFields(client, link)
  if (!created) {
    return { unmodelled: 'category_link_unseeded' }
  }
  await client.query(
    `INSERT INTO fake_match_category_parameter (pk, category, template, default_value)
     VALUES ($1, $2, $3, $4)`,
    [link.pk, category, template, link.default_value],
  )
  return { created }
}

function companyFields(row: CompanyRow): Json {
  return {
    pk: Number(row.pk),
    name: row.name,
    description: row.description,
    email: row.email,
    image: row.image,
    is_manufacturer: row.is_manufacturer,
    is_supplier: row.is_supplier,
  }
}

/**
 * `manufacturer_create_duplicate_name.json` and `manufacturer_create_clashes_with_supplier.json`:
 * name and email are unique together, in the same case and whatever the roles. A create sends no
 * email, so only a company without one clashes.
 */
async function companyNameTaken(client: Client, name: string) {
  const twin = await client.query(
    "SELECT 1 FROM fake_known_company WHERE name = $1 AND email = ''",
    [name],
  )
  return Boolean(twin.rowCount)
}

/** `manufacturer_create.json`: a manufacturer-only company, named and nothing else. */
async function createManufacturer(client: Client, body: Json): Promise<Outcome> {
  const { name } = body
  if (!plainName(name) || body.is_manufacturer !== true || body.is_supplier !== false) {
    return { unmodelled: 'company_create_values' }
  }
  if (await companyNameTaken(client, name)) {
    return { refused: COMPANY_DUPLICATE }
  }
  if (UNSEEDED_NAMES.company.test(name)) {
    return { unmodelled: 'company_name_unseeded' }
  }
  const row: CompanyRow = {
    pk: await nextPk(client),
    name,
    description: '',
    email: '',
    image: null,
    is_manufacturer: true,
    is_supplier: false,
  }
  await client.query(
    `INSERT INTO fake_company (pk, name, is_manufacturer, is_supplier) VALUES ($1, $2, $3, $4)`,
    [row.pk, row.name, row.is_manufacturer, row.is_supplier],
  )
  return { created: { ...COMPANY_CREATED, ...companyFields(row) } }
}

/**
 * A company create. The `/3` supplier create, which also sends a description and perhaps a logo,
 * keeps the owned fake's answer once its name is free: returns false for it.
 */
async function companyCreate(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
  fault: string,
): Promise<boolean> {
  const contentType = String(request.headers['content-type'] ?? '')
  const body: Json | null = contentType.startsWith('multipart/form-data')
    ? multipartFields(contentType, bytes).fields
    : objectBody(bytes)
  if (body && hasFields(body, ['name', 'is_manufacturer', 'is_supplier'])) {
    await create(pool, response, fault, 'manufacturer_create_lost', (client) =>
      createManufacturer(client, body),
    )
    return true
  }
  if (await companyNameTaken(pool, String(body?.name))) {
    reply(response, 400, COMPANY_DUPLICATE)
    return true
  }
  return false
}

/** A list's paging, when its query holds only recorded parameters. An offset pages as DRF does. */
function listQuery(url: URL, known: string[]) {
  const query = url.searchParams
  const names = [...query.keys()]
  const allowed = new Set([...known, 'limit', 'offset'])
  const limit = Number(query.get('limit'))
  const offset = Number(query.get('offset') ?? '0')
  const modelled =
    names.length === new Set(names).size &&
    names.every((name) => allowed.has(name) && query.get(name) !== '') &&
    Number.isSafeInteger(limit) &&
    limit > 0 &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    ['name', null].includes(query.get('ordering'))
  return modelled ? { query, limit, offset } : null
}

function answerPage(
  request: IncomingMessage,
  response: ServerResponse,
  page: { limit: number; offset: number },
  rows: Json[],
) {
  reply(response, 200, {
    count: rows.length,
    ...pageLinks(request, rows.length, page.limit, page.offset),
    results: rows.slice(page.offset, page.offset + page.limit),
  })
}

/**
 * `category_list_*.json`: the direct children of one parent, or the top level, optionally by
 * whole name in the same case. `subcategories` counts every descendant. The recorded order of a
 * case twin puts the lower-case name first; other ties are no evidence of the server's order.
 */
async function categoryList(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
) {
  const page = listQuery(url, ['parent', 'top_level', 'name', 'ordering'])
  const parent = relatedPk(page?.query.get('parent'))
  const topLevel = page?.query.get('top_level') === 'true'
  const name = page?.query.get('name') ?? null
  const sorted = name !== null || page?.query.get('ordering') === 'name'
  const oneParent = page?.query.has('parent') !== page?.query.has('top_level')
  if (!page || !oneParent || (!parent && !topLevel) || !sorted) {
    unmodelled(response, 'category_list_query')
    return
  }
  if (parent && (await categoryPath(pool, parent)).length === 0) {
    unmodelled(response, 'category_parent_unseeded')
    return
  }
  const result = await pool.query(
    `SELECT category.pk,
       (WITH RECURSIVE below AS (
          SELECT pk FROM fake_match_category WHERE parent = category.pk
          UNION
          SELECT child.pk FROM fake_match_category child JOIN below ON child.parent = below.pk
        )
        SELECT count(*)::int FROM below) AS subcategories
     FROM fake_match_category category
     WHERE category.parent IS NOT DISTINCT FROM $1::bigint
       AND ($2::text IS NULL OR category.name = $2)
     ORDER BY lower(category.name), category.name COLLATE "C" DESC, category.pk`,
    [parent, name],
  )
  const rows: Json[] = []
  for (const row of result.rows as { pk: string; subcategories: number }[]) {
    const path = await categoryPath(pool, row.pk)
    rows.push({
      ...CATEGORY_LISTED,
      ...categoryFields(path),
      subcategories: row.subcategories,
    })
  }
  answerPage(request, response, page, rows)
}

/**
 * `template_list_by_name*.json`: `name` matches the whole name in the same case.
 * `template_search_other_case.json`: `search` ignores case. The recording searched for a whole
 * name. A search also finds names that hold each of its words (`SearchFilter`,
 * rest_framework/filters.py), so one that would find any other name is refused.
 */
async function templateList(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
) {
  const page = listQuery(url, ['name', 'search'])
  const name = page?.query.get('name') ?? null
  const search = page?.query.get('search') ?? null
  // Quotes and commas change how a search is split into words.
  if (!page || (name === null) === (search === null) || /["',]/.test(search ?? '')) {
    unmodelled(response, 'template_list_query')
    return
  }
  const result = await pool.query(
    `SELECT * FROM fake_template
     WHERE name = $1
        OR (SELECT bool_and(position(upper(word) IN upper(name)) > 0)
            FROM unnest($2::text[]) AS word)
     ORDER BY name, pk`,
    [name, search?.split(/\s+/) ?? null],
  )
  const rows = result.rows as TemplateRow[]
  if (search !== null && rows.some((row) => row.name.toUpperCase() !== search.toUpperCase())) {
    unmodelled(response, 'template_search_partial')
    return
  }
  answerPage(request, response, page, rows.map(templateFields))
}

/**
 * `company_list_*.json`: `name` matches the whole name in the same case, and
 * `is_manufacturer=true` leaves out a supplier-only company.
 */
async function companyList(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
) {
  const page = listQuery(url, ['name', 'is_manufacturer', 'ordering'])
  const name = page?.query.get('name') ?? null
  const role = page?.query.get('is_manufacturer') ?? null
  if (!page || name === null || (role !== null && role !== 'true')) {
    unmodelled(response, 'company_list_query')
    return
  }
  const result = await pool.query(
    `SELECT * FROM fake_known_company
     WHERE name = $1 AND ($2::boolean IS NOT TRUE OR is_manufacturer)
     ORDER BY pk`,
    [name, role === 'true'],
  )
  const rows = (result.rows as CompanyRow[]).map((row) => ({
    ...COMPANY_LISTED,
    ...companyFields(row),
  }))
  answerPage(request, response, page, rows)
}

/**
 * A stored record's detail read, in the shape its create answers (`docs/InvenTree API.yaml`
 * gives both the same schema). Null leaves the read to the owned fake's answer.
 */
async function storedDetail(pool: Pool, family: string, pk: string): Promise<Json | null> {
  if (family === 'parameter/template') {
    const row = await templateRow(pool, pk)
    return row ? templateFields(row) : null
  }
  if (family === 'company') {
    const result = await pool.query('SELECT * FROM fake_known_company WHERE pk = $1', [pk])
    const row = result.rows[0] as CompanyRow | undefined
    return row ? { ...COMPANY_CREATED, ...companyFields(row) } : null
  }
  if (family === 'part/category/parameters') {
    const result = await pool.query('SELECT * FROM fake_match_category_parameter WHERE pk = $1', [
      pk,
    ])
    return result.rows[0] ? linkFields(pool, result.rows[0]) : null
  }
  return null
}

/** Whether the owned fake answers this read with one of its catalogue read faults. */
function catalogueReadFault(family: string, fault: string) {
  const templateFaults = ['mapping_incomplete', 'parameter_read_unavailable']
  return (
    fault === 'mapping_unavailable' ||
    (family === 'parameter/template' && templateFaults.includes(fault))
  )
}

const CATALOGUE_DETAIL =
  /^\/api\/(part\/category|parameter\/template|part\/category\/parameters|company)\/([1-9][0-9]*)\/$/

async function catalogueDetail(
  pool: Pool,
  response: ServerResponse,
  family: string,
  pk: string,
): Promise<boolean> {
  const stored = await storedDetail(pool, family, pk)
  if (stored) {
    reply(response, 200, stored)
    return true
  }
  const categoryHeld = family === 'part/category' && (await categoryPath(pool, pk)).length > 0
  const linkHeld =
    family === 'part/category/parameters' &&
    (await pool.query('SELECT 1 FROM fake_match_category_parameter WHERE pk = $1', [pk])).rowCount
  if (BigInt(pk) >= BigInt(FIRST_CATALOGUE_PK) && !categoryHeld && !linkHeld) {
    // The 404 of a missing catalogue record is unrecorded.
    unmodelled(response, 'catalogue_record_missing')
    return true
  }
  return false
}

/** Whether a company can take an attachment: one held here, or one the owned fake answers for. */
export async function companyHeld(pool: Pool, pk: string) {
  const held = await pool.query('SELECT 1 FROM fake_known_company WHERE pk = $1', [pk])
  return Boolean(held.rowCount) || BigInt(pk) < BigInt(FIRST_RECORD_PK)
}

/**
 * Answers a `/5` catalogue request; false leaves it to the owned fake. Faults, each storing the
 * record and losing the reply: `category_create_lost`, `template_create_lost`,
 * `category_link_lost` and `manufacturer_create_lost`.
 */
export async function catalogueFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  bytes: Buffer,
  fault: string,
): Promise<boolean> {
  const route = `${request.method} ${url.pathname}`
  const detail = CATALOGUE_DETAIL.exec(url.pathname)
  if (request.method === 'GET' && detail && !catalogueReadFault(detail[1]!, fault)) {
    return catalogueDetail(pool, response, detail[1]!, detail[2]!)
  }
  if (route === 'GET /api/part/category/') {
    await categoryList(pool, request, response, url)
    return true
  }
  if (route === 'GET /api/parameter/template/') {
    await templateList(pool, request, response, url)
    return true
  }
  if (route === 'GET /api/company/') {
    await companyList(pool, request, response, url)
    return true
  }
  const creates: Record<string, [string, (client: Client, body: Json | null) => Promise<Outcome>]> =
    {
      'POST /api/part/category/': ['category_create_lost', createCategory],
      'POST /api/parameter/template/': ['template_create_lost', createTemplate],
      'POST /api/part/category/parameters/': ['category_link_lost', createLink],
    }
  const known = creates[route]
  if (known) {
    const [lostFault, run] = known
    await create(pool, response, fault, lostFault, (client) => run(client, objectBody(bytes)))
    return true
  }
  if (route === 'POST /api/company/') {
    return companyCreate(pool, request, response, bytes, fault)
  }
  return false
}
