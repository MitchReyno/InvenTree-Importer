import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import { unseededCatalogue, UNSEEDED_NAMES } from './unseeded-catalogue.ts'
import { pagedRows } from './inventory-match-lists.ts'
import { byName, found } from './inventree-1.5.0-search.ts'
import {
  FIRST_PKS,
  generated,
  hasFields,
  missingPk,
  notFoundAnswer,
  pageLinks,
  optionalText,
  plainName,
  plainText,
  recorded,
  recordedIn178,
  relatedPk,
  textLength,
  unmodelledAnswer,
  without,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'

// Category, parameter template, category-template link and company requests of `/5`, answered from
// the recordings. A record a test wants InvenTree to hold already is seeded: categories and links
// through `fake.seedMatch`, templates and companies through `fake.seedCatalogue`.
//
// No detail read was recorded. A write's reply holds every optional field, and a read's only those
// asked for, or on by default (`FilterableSerializerMixin.is_field_included`,
// InvenTree/serializers.py). So a category or company reads in its recorded list row's shape. A
// template has no optional field and both of a link's are on by default, so they read as created.
//
// A create that names a record InvenTree doesn't have is refused by DRF (`missingPk`), read from the
// source: `parent`, `category` and `template` are related fields (part/serializers.py).

const CATEGORY_CREATED = recorded('category_create_top_level')
const CATEGORY_DUPLICATE = recorded('category_create_duplicate_under_parent')
/** A read's reply: `category_list_for_parent.json`'s row, without the count of its Parts. */
const CATEGORY_LISTED = without(firstListed('category_list_for_parent'), ['part_count'])
const TEMPLATE_CREATED = recorded('template_create_plain')
const TEMPLATE_DUPLICATE = recorded('template_create_duplicate_name')
const TEMPLATE_DUPLICATE_OTHER_CASE = recorded('template_create_duplicate_name_other_case')
const TEMPLATE_UNITS_INVALID = recorded('template_create_units_invalid')
const TEMPLATE_CHECKBOX_UNITS = recorded('template_create_checkbox_with_units')
const LINK_CREATED = recorded('category_parameter_create')
const LINK_DUPLICATE = recorded('category_parameter_create_duplicate')
const COMPANY_CREATED = recordedIn178('manufacturer_create')
const COMPANY_DUPLICATE = recorded('manufacturer_create_duplicate_name')
/** A read's reply: `company_list_by_name.json`'s row, without the counts of its parts. */
export const COMPANY_LISTED = without(firstListed('company_list_by_name'), [
  'parts_supplied',
  'parts_manufactured',
])

const MAX_UNITS_LENGTH = 25
const MAX_CHOICES_LENGTH = 5000

export interface CatalogueRecords {
  templates?: {
    pk: number
    name: string
    units?: string
    choices?: string
    checkbox?: boolean
    /** `ParameterTemplate.UniqueOptions` (common/models.py in 1.7.8): none, one model or all. */
    unique?: 0 | 1 | 2
    selectionlist?: number
  }[]
  /** A selection list's entries; the list itself holds nothing the app reads. */
  selectionEntries?: { pk: number; list: number; value: string; active?: boolean }[]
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
  unique_rule: number
  selectionlist: string | null
}

export interface CompanyRow {
  pk: string
  name: string
  description: string
  email: string
  image: string | null
  is_manufacturer: boolean
  is_supplier: boolean
}

function firstListed(name: string): Json {
  return (recordedIn178(name).results as Json[])[0]!
}

/**
 * Categories and links are kept in Match's tables, which its lists and category reads use. A
 * company created through the owned fake's `/3` route is in `fake_record`; the view joins both.
 */
export async function initializeCatalogueFake(pool: Pool) {
  await pool.query(
    `CREATE SEQUENCE IF NOT EXISTS fake_catalogue_pk START WITH ${FIRST_PKS.catalogue};
     CREATE TABLE IF NOT EXISTS fake_template (
       pk bigint PRIMARY KEY,
       name text NOT NULL,
       units text NOT NULL DEFAULT '',
       choices text NOT NULL DEFAULT '',
       checkbox boolean NOT NULL DEFAULT false,
       unique_rule integer NOT NULL DEFAULT 0,
       selectionlist bigint
     );
     CREATE TABLE IF NOT EXISTS fake_selection_entry (
       pk bigint PRIMARY KEY,
       list bigint NOT NULL,
       value text NOT NULL,
       active boolean NOT NULL,
       UNIQUE (list, value)
     );
     CREATE TABLE IF NOT EXISTS fake_company (
       pk bigint PRIMARY KEY,
       name text NOT NULL,
       email text NOT NULL DEFAULT '',
       is_manufacturer boolean NOT NULL,
       is_supplier boolean NOT NULL
     );
     CREATE TABLE IF NOT EXISTS fake_deleted_catalogue (
       model text NOT NULL,
       pk bigint NOT NULL,
       PRIMARY KEY (model, pk)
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

export async function seedCatalogue(client: Client, records: CatalogueRecords) {
  for (const row of records.templates ?? []) {
    await client.query(
      `INSERT INTO fake_template (pk, name, units, choices, checkbox, unique_rule, selectionlist)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        row.pk,
        row.name,
        row.units ?? '',
        row.choices ?? '',
        row.checkbox ?? false,
        row.unique ?? 0,
        row.selectionlist ?? null,
      ],
    )
  }
  for (const { pk, list, value, active = true } of records.selectionEntries ?? []) {
    await client.query(
      'INSERT INTO fake_selection_entry (pk, list, value, active) VALUES ($1, $2, $3, $4)',
      [pk, list, value, active],
    )
  }
  for (const row of records.companies ?? []) {
    await client.query(
      `INSERT INTO fake_company (pk, name, email, is_manufacturer, is_supplier)
       VALUES ($1, $2, $3, $4, $5)`,
      [row.pk, row.name, row.email ?? '', row.is_manufacturer, row.is_supplier],
    )
  }
}

export type CatalogueModel = 'category' | 'template' | 'link' | 'company'

const NAMED_TABLES = {
  category: 'fake_match_category',
  template: 'fake_template',
  company: 'fake_company',
} as const

/**
 * Someone changes what a seeded company is (`is_manufacturer`, `is_supplier`, company/models.py).
 */
export async function setCompanyRoles(
  pool: Pool,
  pk: string,
  roles: { manufacturer: boolean; supplier: boolean },
) {
  await pool.query('UPDATE fake_company SET is_manufacturer = $2, is_supplier = $3 WHERE pk = $1', [
    pk,
    roles.manufacturer,
    roles.supplier,
  ])
}

/**
 * Someone renames a record in InvenTree. Records name it by PK, so none of them changes. A category
 * also rewrites its children's paths (`rebuild_lower_nodes`, InvenTree/models.py), which the fake
 * works out when it is read.
 */
export async function renameCatalogueRecord(
  pool: Pool,
  model: keyof typeof NAMED_TABLES,
  pk: string,
  name: string,
) {
  await pool.query(`UPDATE ${NAMED_TABLES[model]} SET name = $2 WHERE pk = $1`, [pk, name])
}

/** Whether InvenTree has no such record: it was deleted, or its PK was never given out. */
async function catalogueMissing(
  client: Client,
  model: Exclude<CatalogueModel, 'company'>,
  pk: string,
  held: boolean,
) {
  return !held && (generated(pk, 'catalogue') || (await catalogueDeleted(client, model, pk)))
}

export async function catalogueDeleted(client: Client, model: CatalogueModel, pk: string) {
  const found = await client.query(
    'SELECT 1 FROM fake_deleted_catalogue WHERE model = $1 AND pk = $2',
    [model, pk],
  )
  return found.rowCount === 1
}

async function categoryMissing(client: Client, pk: string) {
  return catalogueMissing(client, 'category', pk, (await categoryPath(client, pk)).length > 0)
}

export async function templateMissing(client: Client, pk: string) {
  return catalogueMissing(client, 'template', pk, Boolean(await templateRow(client, pk)))
}

async function nextPk(client: Client) {
  const result = await client.query("SELECT nextval('fake_catalogue_pk') AS pk")
  return result.rows[0].pk as string
}

/** The recorded 400 of a create InvenTree refuses. */
function refused(body: Json): Answer {
  return { status: 400, body }
}

export async function categoryPath(client: Client, pk: string): Promise<CategoryRow[]> {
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
// TODO(#1329): a category whose parent isn't held reads as top level, with a path that omits it.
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

/** `category_create_*.json`. */
function categoryCreated(path: CategoryRow[]): Json {
  return {
    ...CATEGORY_CREATED,
    ...categoryFields(path),
    path: path.map((row) => ({ pk: Number(row.pk), name: row.name })),
  }
}

/** A category as a read answers it, or null. `subcategories` counts every descendant. */
async function categoryRead(client: Client, pk: string): Promise<Json | null> {
  const path = await categoryPath(client, pk)
  const below = await client.query(
    `WITH RECURSIVE below AS (
       SELECT pk FROM fake_match_category WHERE parent = $1
       UNION
       SELECT child.pk FROM fake_match_category child JOIN below ON child.parent = below.pk
     )
     SELECT count(*)::int AS subcategories FROM below`,
    [pk],
  )
  return path.length > 0 ? { ...CATEGORY_LISTED, ...categoryFields(path), ...below.rows[0] } : null
}

/**
 * `category_create_*.json`: a name is refused only under the same parent and in the same case,
 * and the top level counts as a parent.
 */
export async function createCategory({ client, body }: Turn): Promise<Answer> {
  if (!hasFields(body, ['name'], ['parent'])) {
    return unmodelledAnswer('category_create_fields')
  }
  const { name } = body
  const parent = 'parent' in body ? relatedPk(body.parent) : null
  // `pathstring` joins names with "/", so a name holding one is unrecorded.
  if (!plainName(name) || name.includes('/') || ('parent' in body && parent === null)) {
    return unmodelledAnswer('category_create_values')
  }
  if (parent !== null && (await categoryMissing(client, parent))) {
    return refused({ parent: [missingPk(parent)] })
  }
  const above = parent === null ? [] : await categoryPath(client, parent)
  if (parent !== null && above.length === 0) {
    return unmodelledAnswer('category_parent_unseeded')
  }
  const twin = await client.query(
    'SELECT 1 FROM fake_match_category WHERE name = $1 AND parent IS NOT DISTINCT FROM $2::bigint',
    [name, parent],
  )
  if (twin.rowCount) {
    return refused(CATEGORY_DUPLICATE)
  }
  if (UNSEEDED_NAMES.category.includes(name)) {
    return unmodelledAnswer('category_name_unseeded')
  }
  const pk = await nextPk(client)
  await client.query('INSERT INTO fake_match_category (pk, name, parent) VALUES ($1, $2, $3)', [
    pk,
    name,
    parent,
  ])
  const path = [...above, { pk, name, parent }]
  return { status: 201, body: categoryCreated(path), stored: 'category_create' }
}

function templateFields(row: TemplateRow): Json {
  return {
    ...TEMPLATE_CREATED,
    pk: Number(row.pk),
    name: row.name,
    units: row.units,
    choices: row.choices,
    checkbox: row.checkbox,
    unique: row.unique_rule,
    selectionlist: row.selectionlist === null ? null : Number(row.selectionlist),
  }
}

/**
 * Units of `backend/config/parameters.yaml` that 1.7.8 takes. `template_create_units.json` recorded
 * `ohm`. The others were put through 1.7.8's `get_unit_registry` and `convert_physical_value`
 * (InvenTree/conversion.py) with the `pint` it pins, 0.26.2. `validate_physical_units`
 * (InvenTree/validators.py) accepts what that registry reads.
 */
const PREFIXED_UNITS = ['ohm', 'V', 'A', 'W', 'F', 'H', 'Hz', 'm', 's']
const PLAIN_UNITS = ['MHz', 'mm', 'ns', 'pF', '°C', '°', '%', 'ppm', 'ppm/K', 'V/µs', 'bit', 'cd']
const knownUnits = (units: string) => [...PREFIXED_UNITS, ...PLAIN_UNITS].includes(units)

/**
 * Whether a value with known units is one `convert_physical_value` was seen to convert: a number
 * alone, in decimals or with an exponent, with the unit, or with an SI prefix where the unit takes
 * one.
 */
export function convertible(units: string, value: string) {
  const [, suffix] = /^-?\d{1,9}(?:\.\d{1,9})?(?:e[+-]?\d{1,2})? ?(\D*)$/i.exec(value) ?? []
  if (suffix === undefined || !knownUnits(units)) {
    return false
  }
  const names = ['', units, ...(units === 'ohm' ? ['Ω'] : [])]
  const prefixed = PREFIXED_UNITS.includes(units) && /^[GMkmµμunp]/.test(suffix)
  return names.includes(suffix) || (prefixed && names.includes(suffix.slice(1)))
}

const PREFIXES: Record<string, number> = {
  G: 1e9,
  M: 1e6,
  k: 1e3,
  m: 1e-3,
  µ: 1e-6,
  μ: 1e-6,
  u: 1e-6,
  n: 1e-9,
  p: 1e-12,
}

/** A `convertible` value in its template's units (`Parameter.calculate_numeric_value`, common/models.py). */
export function convertedValue(units: string, value: string) {
  if (!convertible(units, value)) {
    return null
  }
  const [, number, suffix] = /^(-?[\d.]+(?:e[+-]?\d+)?) ?(\D*)$/i.exec(value)!
  const named = ['', units, 'Ω'].includes(suffix!)
  return Number(number) * (named ? 1 : PREFIXES[suffix![0]!]!)
}

/** The recorded refusal of a template's units, or null for units that were accepted. */
function unitsRefusal(units: string, checkbox: boolean): Answer | null {
  if (checkbox) {
    // `template_create_checkbox_with_units.json` sent volts; other real units are taken alike.
    return knownUnits(units)
      ? refused(TEMPLATE_CHECKBOX_UNITS)
      : unmodelledAnswer('template_checkbox_units')
  }
  if (units === 'bogons') {
    return refused(TEMPLATE_UNITS_INVALID)
  }
  return knownUnits(units) ? null : unmodelledAnswer('template_units')
}

/** `template_create_*.json`: a name is unique in any case, with a wording for each clash. */
export async function createTemplate({ client, body }: Turn): Promise<Answer> {
  if (!hasFields(body, ['name'], ['units', 'choices', 'checkbox'])) {
    return unmodelledAnswer('template_create_fields')
  }
  const { name, units, choices } = body
  const valuesModelled =
    plainName(name) &&
    (units === undefined || plainName(units, MAX_UNITS_LENGTH)) &&
    (choices === undefined || (plainText(choices) && textLength(choices) <= MAX_CHOICES_LENGTH)) &&
    (body.checkbox === undefined || body.checkbox === true)
  const checkbox = body.checkbox === true
  if (!valuesModelled || (choices !== undefined && (units !== undefined || checkbox))) {
    return unmodelledAnswer('template_create_values')
  }
  const same = await client.query(
    'SELECT name FROM fake_template WHERE upper(name) = upper($1) ORDER BY (name = $1) DESC',
    [name],
  )
  const unitsRefused = units === undefined ? null : unitsRefusal(units as string, checkbox)
  if (same.rowCount && unitsRefused) {
    return unmodelledAnswer('template_name_and_units_refused')
  }
  if (unitsRefused) {
    return unitsRefused
  }
  if (same.rowCount) {
    const exact = same.rows[0].name === name
    return refused(exact ? TEMPLATE_DUPLICATE : TEMPLATE_DUPLICATE_OTHER_CASE)
  }
  const unseeded = UNSEEDED_NAMES.template.map((known) => known.toUpperCase())
  if (unseeded.includes((name as string).toUpperCase())) {
    return unmodelledAnswer('template_name_unseeded')
  }
  const row: TemplateRow = {
    pk: await nextPk(client),
    name: name as string,
    units: (units ?? '') as string,
    choices: (choices ?? '') as string,
    checkbox,
    unique_rule: 0,
    selectionlist: null,
  }
  await client.query(
    'INSERT INTO fake_template (pk, name, units, choices, checkbox) VALUES ($1, $2, $3, $4, $5)',
    [row.pk, row.name, row.units, row.choices, row.checkbox],
  )
  return { status: 201, body: templateFields(row), stored: 'template_create' }
}

export async function templateRow(client: Client, pk: string): Promise<TemplateRow | undefined> {
  const result = await client.query('SELECT * FROM fake_template WHERE pk = $1', [pk])
  return result.rows[0] as TemplateRow | undefined
}

/** `parameter_create.json`: a parameter's template, whole. */
export async function templateDetail(client: Client, pk: string): Promise<Json | null> {
  const row = await templateRow(client, pk)
  return row ? templateFields(row) : null
}

interface LinkRow {
  pk: string
  category: string
  template: string
  default_value: string | null
}

/** A link's reply, or null when its category or template isn't held here to describe. */
async function linkFields(client: Client, link: LinkRow): Promise<Json | null> {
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
export async function createLink({ client, body }: Turn): Promise<Answer> {
  const category = relatedPk(body.category)
  const template = relatedPk(body.template)
  if (!hasFields(body, ['category', 'template']) || !category || !template) {
    return unmodelledAnswer('category_link_fields')
  }
  const missing = {
    ...((await categoryMissing(client, category)) ? { category: [missingPk(category)] } : {}),
    ...((await templateMissing(client, template)) ? { template: [missingPk(template)] } : {}),
  }
  if (Object.keys(missing).length > 0) {
    return refused(missing)
  }
  const twin = await client.query(
    'SELECT 1 FROM fake_match_category_parameter WHERE category = $1 AND template = $2',
    [category, template],
  )
  if (twin.rowCount) {
    return refused(LINK_DUPLICATE)
  }
  const link = { pk: await nextPk(client), category, template, default_value: '' }
  const created = await linkFields(client, link)
  if (!created) {
    return unmodelledAnswer('category_link_unseeded')
  }
  await client.query(
    `INSERT INTO fake_match_category_parameter (pk, category, template, default_value)
     VALUES ($1, $2, $3, $4)`,
    [link.pk, category, template, link.default_value],
  )
  return { status: 201, body: created, stored: 'category_link' }
}

export function companyFields(row: CompanyRow): Json {
  return { ...row, pk: Number(row.pk) }
}

/** A company in a create's recorded shape or a read's, whatever its roles, or null. */
async function companyReply(client: Client, pk: string, shape: Json): Promise<Json | null> {
  const result = await client.query('SELECT * FROM fake_known_company WHERE pk = $1', [pk])
  const row = result.rows[0] as CompanyRow | undefined
  return row ? { ...shape, ...companyFields(row) } : null
}

/**
 * `manufacturer_create_duplicate_name.json` and `manufacturer_create_clashes_with_supplier.json`:
 * name and email are unique together, in the same case and whatever the roles. A create sends no
 * email, so only a company without one clashes.
 */
async function companyNameRefusal(client: Client, name: string): Promise<Answer | null> {
  const twin = await client.query(
    "SELECT 1 FROM fake_known_company WHERE name = $1 AND email = ''",
    [name],
  )
  if (twin.rowCount) {
    return refused(COMPANY_DUPLICATE)
  }
  return UNSEEDED_NAMES.company.test(name) ? unmodelledAnswer('company_name_unseeded') : null
}

/** `manufacturer_create.json`: a manufacturer-only company, named and nothing else. */
async function createManufacturer({ client, body }: Turn): Promise<Answer> {
  const { name } = body
  if (!plainName(name) || body.is_manufacturer !== true || body.is_supplier !== false) {
    return unmodelledAnswer('company_create_values')
  }
  const refusal = await companyNameRefusal(client, name)
  if (refusal) {
    return refusal
  }
  const pk = await nextPk(client)
  await client.query(
    'INSERT INTO fake_company (pk, name, is_manufacturer, is_supplier) VALUES ($1, $2, true, false)',
    [pk, name],
  )
  return {
    status: 201,
    body: await companyReply(client, pk, COMPANY_CREATED),
    stored: 'manufacturer_create',
  }
}

/** 1.5.0's API schema: `Company.description`. */
const MAX_COMPANY_DESCRIPTION = 500

/** The supplier company the app sends for `/3` and `/4`, as JSON or as a form with its logo. */
async function createSupplier({ client, body, image, requestId }: Turn): Promise<Answer> {
  const { name, description } = body
  // A form sends each flag as text.
  const [yes, no] = image ? ['true', 'false'] : [true, false]
  const maker = body.is_manufacturer === yes
  if (!hasFields(body, ['name', 'description', 'is_supplier', 'is_manufacturer'])) {
    return unmodelledAnswer('company_create_fields')
  }
  if (body.is_supplier !== yes || (!maker && body.is_manufacturer !== no)) {
    return unmodelledAnswer('company_create_roles')
  }
  if (!plainName(name) || !optionalText(description, MAX_COMPANY_DESCRIPTION)) {
    return unmodelledAnswer('company_create_values')
  }
  const refusal = await companyNameRefusal(client, name)
  if (refusal) {
    return refusal
  }
  const digest = image && createHash('sha256').update(image.bytes).digest('hex')
  const logo = image && `/media/company_images/bench-${digest!.slice(0, 16)}.${image.extension}`
  const stored = { name, description, is_supplier: true, is_manufacturer: maker, image: logo }
  const made = await client.query(
    `INSERT INTO fake_record (family, request_id, body, image_sha256)
     VALUES ('company', $1, $2, $3) RETURNING pk`,
    [requestId, stored, digest],
  )
  const reply = await companyReply(client, made.rows[0].pk as string, COMPANY_CREATED)
  return { status: 201, body: reply, stored: 'record_create' }
}

export async function createCompany(turn: Turn): Promise<Answer> {
  const manufacturer = hasFields(turn.body, ['name', 'is_manufacturer', 'is_supplier'])
  return manufacturer && !turn.image ? createManufacturer(turn) : createSupplier(turn)
}

/** A page of a list, which the front door has admitted with a `limit`. Faults, as `pagedRows`'s. */
export function pageOf({ request, query, fault }: Turn, rows: Json[]): Answer {
  const limit = Number(query.get('limit'))
  const offset = Number(query.get('offset') ?? '0')
  const { count, results } = pagedRows(rows, offset, limit, fault)
  return { status: 200, body: { count, ...pageLinks(request, count, limit, offset), results } }
}

/**
 * `category_list_*.json`: the direct children of one parent, or the top level, optionally by
 * whole name in the same case, or by a search (`CategoryList.search_fields`, part/api.py). The
 * recorded order of a case twin puts the lower-case name first; other ties are no evidence of the
 * server's order. With neither filter it is the whole tree: `CategoryFilter.filter_parent` and
 * `filter_top_level` (part/api.py) run only for the filter given. Read from the source, not recorded.
 */
export async function categoryList(turn: Turn): Promise<Answer> {
  const { client, query } = turn
  const parent = query.get('parent')
  if (parent && (await categoryPath(client, parent)).length === 0) {
    return unmodelledAnswer('category_parent_unseeded')
  }
  const result = await client.query(
    `SELECT pk FROM fake_match_category
     WHERE ($3 OR parent IS NOT DISTINCT FROM $1::bigint) AND ($2::text IS NULL OR name = $2)
     ORDER BY lower(name), name COLLATE "C" DESC, pk`,
    [parent, query.get('name'), parent === null && !query.has('top_level')],
  )
  const rows: Json[] = []
  for (const row of result.rows as { pk: string }[]) {
    rows.push((await categoryRead(client, row.pk))!)
  }
  return pageOf(turn, found(rows, ['name', 'description', 'pathstring'], query.get('search')))
}

/**
 * `template_list_by_name*.json`: `name` matches the whole name in the same case.
 * `template_search_other_case.json`: `search` ignores case. It also finds a name that only holds
 * its words (`ParameterTemplateList.search_fields`, common/api.py).
 */
export async function templateList(turn: Turn): Promise<Answer> {
  const { client, query } = turn
  const result = await client.query(
    'SELECT * FROM fake_template WHERE $1::text IS NULL OR name = $1',
    [query.get('name')],
  )
  const rows = (result.rows as TemplateRow[]).map(templateFields)
  return pageOf(turn, found(rows, ['name', 'description'], query.get('search')).sort(byName))
}

/** Every company seeded or created. */
export async function companiesKnown(client: Client) {
  return (await client.query('SELECT * FROM fake_known_company')).rows as CompanyRow[]
}

/** What a company list's `search` looks in (`CompanyList.search_fields`, company/api.py). */
export const COMPANY_SEARCHED = ['name', 'description', 'website', 'tax_id']

/**
 * `company_list_*.json`: `name` matches the whole name in the same case, and
 * `is_manufacturer=true` leaves out a supplier-only company.
 */
export async function companyList(turn: Turn): Promise<Answer> {
  const result = await turn.client.query(
    `SELECT * FROM fake_known_company
     WHERE ($1::text IS NULL OR name = $1) AND ($2::boolean IS NOT TRUE OR is_manufacturer)`,
    [turn.query.get('name'), turn.query.has('is_manufacturer')],
  )
  const rows = (result.rows as CompanyRow[]).map((row) => ({
    ...COMPANY_LISTED,
    ...companyFields(row),
  }))
  return pageOf(turn, found(rows, COMPANY_SEARCHED, turn.query.get('search')).sort(byName))
}

async function linkReply(client: Client, pk: string): Promise<Json | null> {
  const sql = 'SELECT * FROM fake_match_category_parameter WHERE pk = $1'
  const row = (await client.query(sql, [pk])).rows[0] as LinkRow | undefined
  if (!row) {
    return null
  }
  // A seeded link may name records no test seeded, which a full reply would have to describe.
  const own = { ...row, pk: Number(row.pk), category: Number(row.category) }
  return (await linkFields(client, row)) ?? { ...own, template: Number(row.template) }
}

/** The catalogue models' detail replies. */
const DETAILS = {
  'part/category': categoryRead,
  'parameter/template': async (client: Client, pk: string) => {
    const row = await templateRow(client, pk)
    return row ? templateFields(row) : null
  },
  'part/category/parameters': linkReply,
  company: (client: Client, pk: string) => companyReply(client, pk, COMPANY_LISTED),
}

/** How each family's records are missed: the 404's model, and where generated PKs start. */
const MISSING = {
  'part/category': { model: 'category', missing: 'PartCategory', range: 'catalogue' },
  'parameter/template': { model: 'template', missing: 'ParameterTemplate', range: 'catalogue' },
  'part/category/parameters': {
    model: 'link',
    missing: 'PartCategoryParameterTemplate',
    range: 'catalogue',
  },
  company: { model: 'company', missing: 'Company', range: 'record' },
} as const

/**
 * A detail read. A record below the generated range that no test seeded or deleted gets the owned
 * fake's placeholder, with its PKs as numbers. Only a company's 404 is recorded. Faults from `/3`: `mapping_unavailable`, and for a template `parameter_read_unavailable` and
 * `mapping_incomplete`.
 */
export function catalogueDetail(family: keyof typeof DETAILS) {
  return async ({ client, pk, fault }: Turn): Promise<Answer> => {
    const template = family === 'parameter/template'
    if (fault === 'mapping_unavailable' || (template && fault === 'parameter_read_unavailable')) {
      return { status: 503, body: {} }
    }
    if (template && fault === 'mapping_incomplete') {
      return { status: 200, body: { pk: Number(pk), name: 'Resistance' } }
    }
    const { model, missing, range } = MISSING[family]
    const held = await DETAILS[family](client, pk)
    if (!held && (generated(pk, range) || (await catalogueDeleted(client, model, pk)))) {
      return notFoundAnswer(missing)
    }
    const body = held ?? unseededCatalogue(family, pk)
    const pks = Object.entries(body).filter(([name]) =>
      ['pk', 'category', 'template'].includes(name),
    )
    const numbers = pks.map(([name, value]) => [name, Number(value)])
    return { status: 200, body: { ...body, ...Object.fromEntries(numbers) } }
  }
}

export async function companyHeld(client: Client, pk: string) {
  const held = await client.query('SELECT 1 FROM fake_known_company WHERE pk = $1', [pk])
  return Boolean(held.rowCount)
}

export async function companyWithRole(
  client: Client,
  pk: string,
  role: 'manufacturer' | 'supplier',
) {
  const held = await client.query(`SELECT 1 FROM fake_known_company WHERE pk = $1 AND is_${role}`, [
    pk,
  ])
  return Boolean(held.rowCount)
}

async function companyMissing(client: Client, pk: string) {
  const held = await companyHeld(client, pk)
  return !held && (generated(pk, 'record') || (await catalogueDeleted(client, 'company', pk)))
}

/** Whether InvenTree has a company of this role: a held one, or an unseeded one's placeholder. */
export async function companyChoice(client: Client, pk: string, role: 'manufacturer' | 'supplier') {
  if ((await companyHeld(client, pk)) || (await companyMissing(client, pk))) {
    return companyWithRole(client, pk, role)
  }
  return unseededCatalogue('company', pk)[`is_${role}`] === true
}

/** Whether a category is held, or is one a detail read answers for unseeded. */
export async function categoryKnown(client: Client, pk: string) {
  return !(await categoryMissing(client, pk))
}
