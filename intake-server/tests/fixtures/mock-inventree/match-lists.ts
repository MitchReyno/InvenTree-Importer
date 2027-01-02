import type { Pool } from 'pg'
import { templateDetail } from './catalogue.ts'
import { searchWords } from './search.ts'
import { FIRST_PKS, pagedRows, type Client, type Json } from './shared.ts'

// Match's list reads: the rows, their order and how each model's list serialises them.

export class FakeBadRequest extends Error {}

const LISTED = {
  '/api/part/': 'fake_part',
  '/api/parameter/': 'fake_parameter',
  '/api/company/part/manufacturer/': 'fake_listed_manufacturer_part',
  '/api/company/part/': 'fake_listed_supplier_part',
} as const

export type ReadList = keyof typeof LISTED

/** A record's row as its list holds it, or undefined if the mock has none. */
export async function listedRow(client: Client, path: ReadList, pk: string) {
  const { rows } = await client.query(`SELECT * FROM ${LISTED[path]} WHERE pk = $1`, [pk])
  return rows[0] as Json | undefined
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
  const marked = await pool.query('SELECT 1 FROM fake_unpurchaseable_part WHERE pk = $1', [pk])
  return marked.rowCount === 1
}

/** The full Part serializer's fields Match reads. */
export function fullPart(row: Record<string, unknown>) {
  return {
    pk: Number(row.pk),
    name: row.name,
    IPN: row.ipn,
    description: row.description,
    category: row.category === null ? null : Number(row.category),
    image: row.image,
    active: row.active,
    variant_of: row.variant_of === null ? null : Number(row.variant_of),
    // Only Parts seeded with a link carry one, so earlier reads keep their shape.
    ...(row.link === null || row.link === undefined ? {} : { link: row.link }),
  }
}

/** InvenTree's brief Part: no category or variant_of. */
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

async function partsByPk(client: Client, pks: unknown[]) {
  if (pks.length === 0) {
    return new Map<string, Record<string, unknown>>()
  }
  const result = await client.query('SELECT * FROM fake_part WHERE pk = ANY($1::bigint[])', [pks])
  const rows = result.rows as Record<string, unknown>[]
  return new Map(rows.map((row) => [String(row.pk), row]))
}

/**
 * Parts that hold every word in one field or another. InvenTree looks in more
 * (`PartList.search_fields`, part/api.py), such as keywords, MPNs and SKUs, which are left out here.
 */
function partSearch(query: URLSearchParams): MatchPage {
  return {
    sql: `
      SELECT * FROM fake_part
      WHERE NOT EXISTS (
        SELECT 1 FROM unnest($1::text[]) word
        WHERE NOT concat_ws(E'\\n', name, ipn, description) ILIKE '%' || word || '%')
      ORDER BY name, pk`,
    values: [searchWords(query.get('search') ?? '')],
  }
}

function manufacturerParts(query: URLSearchParams): MatchPage {
  return {
    sql: `
      SELECT * FROM fake_listed_manufacturer_part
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

function supplierParts(query: URLSearchParams): MatchPage {
  return {
    sql: `
      SELECT * FROM fake_listed_supplier_part
      WHERE ($1::text IS NULL OR sku = $1)
        AND ($2::bigint IS NULL OR supplier = $2)
        AND ($3::bigint IS NULL OR part = $3)
      ORDER BY sku, pk`,
    values: [query.get('SKU'), idFilter(query, 'supplier'), idFilter(query, 'part')],
  }
}

/**
 * A Part filter covers its variant tree unless include_variants=false, as InvenTree's does.
 * `StockList.ordering_field_aliases` (stock/api.py) sorts `part` by the Part's name, and an item
 * with no batch has it empty (`stock_read.json`).
 */
function stockItems(query: URLSearchParams): MatchPage {
  return {
    sql: `
      WITH RECURSIVE tree AS (
        SELECT $1::bigint AS pk
        UNION
        SELECT part.pk FROM fake_part part JOIN tree ON part.variant_of = tree.pk
        WHERE $2::boolean
      )
      SELECT pk, part, COALESCE(details->>'batch', '') AS batch, quantity, location
      FROM fake_stock item
      WHERE ($1::bigint IS NULL OR part IN (SELECT pk FROM tree))
        AND ($3::text IS NULL OR lower(details->>'batch') = lower($3))
        AND ($4::text IS NULL OR $4 = ANY(tags))
      ORDER BY (SELECT name FROM fake_part listed WHERE listed.pk = item.part), pk`,
    values: [
      idFilter(query, 'part'),
      flag(query, 'include_variants', true),
      query.get('batch'),
      query.get('tags__name'),
    ],
  }
}

/**
 * Rows that tie go by PK in the same direction (`InvenTreeOrderingFilter`, InvenTree/filters.py).
 * Files of one day tie, since `Attachment.upload_date` is a date (common/models.py).
 */
function modelScoped(table: 'parameter' | 'attachment', field: 'template' | 'upload_date') {
  const order = field === 'upload_date' ? "(upload_date AT TIME ZONE 'UTC')::date" : field
  const direction = (query: URLSearchParams) =>
    query.get('ordering') === `-${field}` ? 'DESC' : 'ASC'
  return (query: URLSearchParams): MatchPage => ({
    sql: `
      SELECT * FROM fake_${table}
      WHERE ($1::text IS NULL OR model_type = $1)
        AND ($2::bigint IS NULL OR model_id = $2)
      ORDER BY ${order} ${direction(query)}, pk ${direction(query)}`,
    values: [query.get('model_type'), idFilter(query, 'model_id')],
  })
}

/** An unknown category skips the filter; a known one includes its ancestors' mappings. */
function categoryParameters(query: URLSearchParams): MatchPage {
  return {
    sql: `
      WITH RECURSIVE lineage AS (
        SELECT asked.pk, held.parent
        FROM (SELECT $1::bigint AS pk) asked LEFT JOIN fake_category held USING (pk)
        WHERE held.pk IS NOT NULL
           OR (asked.pk < $2::bigint AND NOT EXISTS (
             SELECT 1 FROM fake_deleted gone WHERE gone.model = 'category' AND gone.pk = asked.pk))
        UNION
        SELECT category.pk, category.parent
        FROM fake_category category JOIN lineage ON category.pk = lineage.parent
      )
      SELECT * FROM fake_category_parameter
      WHERE NOT EXISTS (SELECT 1 FROM lineage)
         OR category IN (SELECT pk FROM lineage)
         OR category IN (SELECT parent FROM lineage WHERE parent < $2::bigint)
      ORDER BY pk`,
    values: [idFilter(query, 'category'), FIRST_PKS.catalogue],
  }
}

const MATCH_LIST_ROUTES: Record<string, (query: URLSearchParams) => MatchPage> = {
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
): Promise<Json[]> {
  if (path === '/api/part/') {
    const held = await client.query<{ pk: string }>('SELECT pk FROM fake_virtual_part')
    const virtual = new Set(held.rows.map(({ pk }) => pk))
    return rows.map((row) => ({ ...fullPart(row), virtual: virtual.has(String(row.pk)) }))
  }
  const partDetail = flag(query, 'part_detail', path === '/api/stock/')
  const parts = partDetail
    ? await partsByPk(
        client,
        rows.map((row) => row.part),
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
        manufacturer_part: row.manufacturer_part && Number(row.manufacturer_part),
        pack_quantity_native: Number(row.pack_quantity),
        packaging: row.packaging,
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
        const detail = await templateDetail(client, String(row.template))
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
      const detail = await templateDetail(client, String(row.template))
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

export async function matchList(pool: Client, path: string, query: URLSearchParams, fault: string) {
  const page = MATCH_LIST_ROUTES[path](query)
  const { rows } = await pool.query(page.sql, page.values)
  const listed = await matchRows(pool, path, query, rows)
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
