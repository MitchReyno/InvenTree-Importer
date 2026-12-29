import type { Pool } from 'pg'
import type { Client, Json } from './inventree-1.5.0-shared.ts'

// Match's list reads: the rows, their order and how each model's list serialises them.

/** PostgreSQL's undefined_table: the dev fake runs without creating Match tables. */
export const UNDEFINED_TABLE = '42P01'

export class FakeBadRequest extends Error {}

/** The relation each Match list reads: Match's own seeds, or under `/5` the run's records too. */
export interface MatchTables {
  part: string
  manufacturerPart: string
  supplierPart: string
  stock: string
  parameter: string
  attachment: string
  /** What `ordering=part` sorts the stock list by. */
  stockOrder: string
  /** Categories below this PK exist though no test seeded them. */
  unseededCategories: number
  /** Where a behaviour keeps the catalogue records a test deleted, if it does. */
  deletedCatalogue?: string
  /** The `template_detail` of a parameter or category link, by a behaviour that keeps its templates. */
  templateDetail?: (client: Client, template: string) => Promise<Json | null>
}

const SEEDED_TABLES: MatchTables = {
  // TODO(#1357): these three lists leave out the Parts and company parts a run made.
  part: 'fake_match_part',
  manufacturerPart: 'fake_match_manufacturer_part',
  supplierPart: 'fake_match_supplier_part',
  // Stock the run made too: `stock_list_for_part.json`, where one made without a batch has it empty.
  stock: `(
    SELECT pk, part, batch, quantity, tags, location FROM fake_match_stock
    UNION ALL
    SELECT pk, part::bigint, '', quantity, '{}', location::bigint FROM fake_stock
  ) AS held`,
  parameter: 'fake_match_parameter',
  attachment: 'fake_match_attachment',
  stockOrder: 'part',
  unseededCategories: 0,
}

interface MatchPage {
  sql: string
  values: unknown[]
}

/** InvenTree answers 400 for a non-integer ID filter; the fake does the same. */
function idFilter(query: URLSearchParams, name: string): string | null {
  const value = query.get(name)
  if (value === null) {
    return null
  }
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new FakeBadRequest()
  }
  return value
}

function flag(query: URLSearchParams, name: string, fallback: boolean) {
  const value = query.get(name)
  return value === null ? fallback : ['true', '1'].includes(value.toLowerCase())
}

/** Whether a test marked this Part as one InvenTree doesn't buy. */
export async function unpurchaseablePart(pool: Pool, pk: string) {
  try {
    const marked = await pool.query('SELECT 1 FROM fake_unpurchaseable_part WHERE pk = $1', [pk])
    return marked.rowCount === 1
  } catch (error) {
    if ((error as { code?: string }).code !== UNDEFINED_TABLE) {
      throw error
    }
    return false
  }
}

/** The full Part serializer's fields Match reads; IPN defaults to "" as InvenTree's does. */
export function fullPart(row: Record<string, unknown>) {
  return {
    pk: Number(row.pk),
    name: row.name,
    IPN: row.ipn ?? '',
    description: row.description,
    category: row.category === null ? null : Number(row.category),
    image: row.image,
    active: row.active,
    variant_of: row.variant_of === null ? null : Number(row.variant_of),
    // Only Parts seeded with a link carry one, so earlier reads keep their shape.
    ...(row.link === null || row.link === undefined ? {} : { link: row.link }),
  }
}

/** InvenTree's brief Part: nullable IPN, no category or variant_of. */
function briefPart(row: Record<string, unknown> | undefined) {
  if (!row) {
    return null
  }
  return {
    pk: Number(row.pk),
    name: row.name,
    IPN: row.ipn,
    description: row.description,
    image: row.image,
    active: row.active,
  }
}

async function partsByPk(client: Client, pks: unknown[], tables: MatchTables) {
  if (pks.length === 0) {
    return new Map<string, Record<string, unknown>>()
  }
  const result = await client.query(`SELECT * FROM ${tables.part} WHERE pk = ANY($1::bigint[])`, [
    pks,
  ])
  const rows = result.rows as Record<string, unknown>[]
  return new Map(rows.map((row) => [String(row.pk), row]))
}

function partSearch(query: URLSearchParams, tables: MatchTables): MatchPage {
  const search = query.get('search')
  return {
    sql: `
      SELECT * FROM ${tables.part}
      WHERE $1::text IS NULL
         OR name ILIKE '%' || $1 || '%'
         OR ipn ILIKE '%' || $1 || '%'
         OR description ILIKE '%' || $1 || '%'
      ORDER BY name, pk`,
    values: [search],
  }
}

function manufacturerParts(query: URLSearchParams, tables: MatchTables): MatchPage {
  return {
    sql: `
      SELECT * FROM ${tables.manufacturerPart}
      WHERE ($1::text IS NULL OR mpn = $1)
        AND ($2::bigint IS NULL OR manufacturer = $2)
        AND ($3::bigint IS NULL OR part = $3)
        AND ($4::text IS NULL OR mpn ILIKE '%' || $4 || '%')
      ORDER BY mpn, pk`,
    values: [
      query.get('MPN'),
      idFilter(query, 'manufacturer'),
      idFilter(query, 'part'),
      query.get('search'),
    ],
  }
}

function supplierParts(query: URLSearchParams, tables: MatchTables): MatchPage {
  return {
    sql: `
      SELECT * FROM ${tables.supplierPart}
      WHERE ($1::text IS NULL OR sku = $1)
        AND ($2::bigint IS NULL OR supplier = $2)
        AND ($3::bigint IS NULL OR part = $3)
      ORDER BY sku, pk`,
    values: [query.get('SKU'), idFilter(query, 'supplier'), idFilter(query, 'part')],
  }
}

/** A Part filter covers its variant tree unless include_variants=false, as InvenTree's does. */
function stockItems(query: URLSearchParams, tables: MatchTables): MatchPage {
  return {
    sql: `
      WITH RECURSIVE tree AS (
        SELECT $1::bigint AS pk
        UNION
        SELECT part.pk FROM fake_match_part part JOIN tree ON part.variant_of = tree.pk
        WHERE $2::boolean
      )
      SELECT * FROM ${tables.stock}
      WHERE ($1::bigint IS NULL OR part IN (SELECT pk FROM tree))
        AND ($3::text IS NULL OR lower(batch) = lower($3))
        AND ($4::text IS NULL OR $4 = ANY(tags))
      ORDER BY ${tables.stockOrder}, pk`,
    values: [
      idFilter(query, 'part'),
      flag(query, 'include_variants', true),
      query.get('batch'),
      query.get('tags__name'),
    ],
  }
}

function modelScoped(table: 'parameter' | 'attachment', order: string) {
  return (query: URLSearchParams, tables: MatchTables): MatchPage => ({
    sql: `
      SELECT * FROM ${tables[table]}
      WHERE ($1::text IS NULL OR model_type = $1)
        AND ($2::bigint IS NULL OR model_id = $2)
      ORDER BY ${order}${query.get('ordering') === `-${order}` ? ' DESC' : ''}, pk`,
    values: [query.get('model_type'), idFilter(query, 'model_id')],
  })
}

/** An unknown category skips the filter; a known one includes its ancestors' mappings. */
function categoryParameters(query: URLSearchParams, tables: MatchTables): MatchPage {
  const deleted = tables.deletedCatalogue
    ? `EXISTS (SELECT 1 FROM ${tables.deletedCatalogue} gone
               WHERE gone.model = 'category' AND gone.pk = asked.pk)`
    : 'false'
  return {
    sql: `
      WITH RECURSIVE lineage AS (
        SELECT asked.pk, held.parent
        FROM (SELECT $1::bigint AS pk) asked LEFT JOIN fake_match_category held USING (pk)
        WHERE held.pk IS NOT NULL OR (asked.pk < $2::bigint AND NOT ${deleted})
        UNION
        SELECT category.pk, category.parent
        FROM fake_match_category category JOIN lineage ON category.pk = lineage.parent
      )
      SELECT * FROM fake_match_category_parameter
      WHERE NOT EXISTS (SELECT 1 FROM lineage)
         OR category IN (SELECT pk FROM lineage)
         OR category IN (SELECT parent FROM lineage WHERE parent < $2::bigint)
      ORDER BY pk`,
    values: [idFilter(query, 'category'), tables.unseededCategories],
  }
}

const MATCH_LIST_ROUTES: Record<
  string,
  (query: URLSearchParams, tables: MatchTables) => MatchPage
> = {
  '/api/part/': partSearch,
  '/api/company/part/manufacturer/': manufacturerParts,
  '/api/company/part/': supplierParts,
  '/api/stock/': stockItems,
  '/api/parameter/': modelScoped('parameter', 'template'),
  '/api/attachment/': modelScoped('attachment', 'upload_date'),
  '/api/part/category/parameters/': categoryParameters,
}

/** Whether a path is one of Match's lists. */
export function listsMatch(path: string) {
  return Object.hasOwn(MATCH_LIST_ROUTES, path)
}

export async function matchRows(
  client: Client,
  path: string,
  query: URLSearchParams,
  rows: Json[],
  tables: MatchTables,
): Promise<Json[]> {
  if (path === '/api/part/') {
    return rows.map(fullPart)
  }
  const partDetail = flag(query, 'part_detail', path === '/api/stock/')
  const parts = partDetail
    ? await partsByPk(
        client,
        rows.map((row) => row.part),
        tables,
      )
    : new Map()
  const detail = (row: Record<string, unknown>) =>
    partDetail ? { part_detail: briefPart(parts.get(String(row.part))) } : {}
  if (path === '/api/company/part/manufacturer/') {
    const company = flag(query, 'manufacturer_detail', false)
    return rows.map((row) => {
      const manufacturer = { pk: Number(row.manufacturer), name: row.manufacturer_name }
      return {
        pk: Number(row.pk),
        part: Number(row.part),
        MPN: row.mpn,
        manufacturer: Number(row.manufacturer),
        ...(company ? { manufacturer_detail: manufacturer } : {}),
        ...detail(row),
      }
    })
  }
  if (path === '/api/company/part/') {
    const company = flag(query, 'supplier_detail', false)
    return rows.map((row) => {
      const supplier = { pk: Number(row.supplier), name: row.supplier_name }
      return {
        pk: Number(row.pk),
        part: Number(row.part),
        SKU: row.sku,
        supplier: Number(row.supplier),
        // Only the `/5` list holds which manufacturer part a supplier part is of.
        ...('manufacturer_part' in row
          ? { manufacturer_part: row.manufacturer_part && Number(row.manufacturer_part) }
          : {}),
        ...('pack_quantity' in row
          ? { pack_quantity_native: Number(row.pack_quantity), packaging: row.packaging }
          : {}),
        ...(company ? { supplier_detail: supplier } : {}),
        ...detail(row),
      }
    })
  }
  if (path === '/api/stock/') {
    return rows.map((row) => ({
      pk: Number(row.pk),
      part: Number(row.part),
      batch: row.batch,
      // InvenTree serializes quantity as a JSON number.
      quantity: Number(row.quantity),
      location: row.location === null ? null : Number(row.location),
      ...detail(row),
    }))
  }
  if (path === '/api/parameter/') {
    return Promise.all(
      rows.map(async (row) => {
        const detail = await tables.templateDetail?.(client, String(row.template))
        return {
          pk: Number(row.pk),
          template: Number(row.template),
          // InvenTree's parameter serializer names the model by its content type.
          model_type: row.model_type === 'part' ? 'part.part' : row.model_type,
          model_id: Number(row.model_id),
          data: row.data,
          ...(detail ? { template_detail: detail } : {}),
        }
      }),
    )
  }
  if (path === '/api/attachment/') {
    return rows.map((row) => ({
      pk: Number(row.pk),
      model_type: row.model_type,
      model_id: Number(row.model_id),
      attachment: row.attachment,
      // `Attachment.basename`: the stored file's own name, or none for a link.
      filename: (row.attachment as string | null)?.split('/').at(-1) ?? null,
      link: row.link,
      comment: row.comment,
      upload_date: (row.upload_date as Date).toISOString().slice(0, 10),
    }))
  }
  return Promise.all(
    rows.map(async (row) => {
      const detail = await tables.templateDetail?.(client, String(row.template))
      return {
        pk: Number(row.pk),
        category: Number(row.category),
        template: Number(row.template),
        // `category_parameter_list.json`: a link is listed with its template.
        ...(detail ? { template_detail: detail } : {}),
        default_value: row.default_value,
      }
    }),
  )
}

/** Parameters and Part attachments the effects created, listed beside the seeded rows. */
async function createdListRows(pool: Client, path: string, query: URLSearchParams) {
  const modelId = idFilter(query, 'model_id')
  if (query.get('model_type') !== 'part' || modelId === null) {
    return []
  }
  if (path === '/api/parameter/') {
    const exists = await pool.query("SELECT to_regclass('public.fake_supported') AS relation")
    if (!exists.rows[0].relation) {
      return []
    }
    const created = await pool.query(
      `SELECT pk, body FROM fake_supported
       WHERE family = 'parameter' AND body->>'model_id' = $1 ORDER BY pk`,
      [modelId],
    )
    return created.rows.map((row) => ({
      pk: row.pk,
      model_type: 'part',
      model_id: row.body.model_id,
      template: row.body.template,
      data: row.body.data,
    }))
  }
  if (path === '/api/attachment/') {
    const exists = await pool.query("SELECT to_regclass('public.fake_part_attachment') AS relation")
    if (!exists.rows[0].relation) {
      return []
    }
    const created = await pool.query(
      `SELECT pk, part, filename, comment FROM fake_part_attachment
       WHERE model_type = 'part' AND part = $1 ORDER BY pk`,
      [modelId],
    )
    return created.rows.map((row) => ({
      pk: row.pk,
      model_type: 'part',
      model_id: row.part,
      attachment: `/media/attachments/part/${row.part}/${row.filename}`,
      link: null,
      comment: row.comment,
      upload_date: new Date(),
    }))
  }
  return []
}

/**
 * One page of a list, under two faults. `list_count_ahead` reports one row more than any page will
 * hold, as a concurrent insert can. `list_duplicate_first` repeats the first row in place of the
 * rest, at a count that matches.
 */
export function pagedRows(rows: Json[], offset: number, limit: number, fault: string) {
  const count = fault === 'list_count_ahead' ? rows.length + 1 : rows.length
  const repeated = fault === 'list_duplicate_first' && rows.length > 1
  const results = repeated ? rows.map(() => rows[0]!) : rows.slice(offset, offset + limit)
  return { count, results }
}

export async function matchList(
  pool: Client,
  path: string,
  query: URLSearchParams,
  fault: string,
  tables = SEEDED_TABLES,
) {
  const page = MATCH_LIST_ROUTES[path](query, tables)
  let rows: Record<string, unknown>[]
  try {
    rows = (await pool.query(page.sql, page.values)).rows
  } catch (error) {
    if ((error as { code?: string }).code !== UNDEFINED_TABLE) {
      throw error
    }
    rows = []
  }
  if (tables === SEEDED_TABLES) {
    rows = [...rows, ...(await createdListRows(pool, path, query))]
  }
  const listed = await matchRows(pool, path, query, rows, tables)
  // `list_wrong_model` answers Part-scoped rows as if they belonged to a company.
  const results =
    fault === 'list_wrong_model' && Array.isArray(listed)
      ? listed.map((row) => ({ ...row, model_type: 'company.company' }))
      : listed
  const limit = query.get('limit')
  // Without a limit InvenTree returns a bare array of every row.
  if (limit === null) {
    return results
  }
  const offset = Number(query.get('offset') ?? '0')
  const paged = pagedRows(results, offset, Number(limit), fault)
  return { count: paged.count, next: null, previous: null, results: paged.results }
}
