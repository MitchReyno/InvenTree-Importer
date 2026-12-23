import {
  COMPANY_LISTED,
  companyFields,
  pageOf,
  type CompanyRow,
} from './inventree-1.5.0-catalogue-fake.ts'
import { unseededCatalogue } from './effects-fake.ts'
import { is, paged, queryTaken, text } from './inventree-1.5.0-front-door.ts'
import {
  generated,
  locationDeleted,
  notFoundAnswer,
  recorded,
  unmodelledAnswer,
  without,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'

// Capture's location and supplier pickers: the list each searches, and the detail read a typed PK
// and a saved default use. `/4` and `/5` answer alike, except which companies InvenTree holds.

/** The lists' queries (`listPath`, src/inventory/transport.ts). */
const SEARCHED = { ordering: is('name') }
export const LOCATIONS = paged(SEARCHED, { search: text })
export const SUPPLIERS = paged({ ...SEARCHED, is_supplier: is('true') }, { search: text })

/** `location_list.json`'s row, without the counts of its stock and sub-locations. */
const LOCATIONSED = without((recorded('location_list').results as Json[])[0]!, [
  'items',
  'sublocations',
])

/**
 * The unseeded records the lists hold, so a new mock has some to pick. The detail reads answer for
 * every PK below the generated range, which a list can't. A company's roles are its detail read's.
 */
const EXISTING_LOCATIONS = ['43', '48']
const EXISTING_SUPPLIERS = ['602', '603']

/**
 * A search's words as `search_smart_split` gives them (rest_framework/filters.py in DRF 3.17.1):
 * split at spaces and, outside quotes, at commas. `InvenTreeSearchFilter.get_search_terms`
 * (InvenTree/filters.py) then trims each and drops blank ones.
 */
export function searchWords(search: string): string[] {
  // `smart_split_re`, django/utils/text.py in Django 5.2.16.
  const terms = search.match(
    /(?:[^\s'"]*(?:(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')[^\s'"]*)+)|\S+/g,
  )
  return (terms ?? [])
    .map((term) => term.replace(/^,+|,+$/g, ''))
    .flatMap((term) => {
      const quote = term[0]
      return (quote === '"' || quote === "'") && term.endsWith(quote)
        ? [term.slice(1, -1).replaceAll(`\\${quote}`, quote).replaceAll('\\\\', '\\')]
        : term.split(',')
    })
    .map((word) => word.trim())
    .filter((word) => word !== '')
}

/** Rows that hold every word in one field or another, in any case (`location_list_search_*.json`). */
function found(rows: Json[], fields: string[], search: string | null) {
  const words = searchWords(search ?? '').map((word) => word.toUpperCase())
  return rows.filter((row) =>
    words.every((word) => fields.some((name) => String(row[name]).toUpperCase().includes(word))),
  )
}

const collator = new Intl.Collator('en')

/** `location_list.json`: by name whatever its case, then by PK (`get_ordering`, InvenTree/filters.py). */
function byName(left: Json, right: Json) {
  return (
    collator.compare(String(left.name), String(right.name)) || Number(left.pk) - Number(right.pk)
  )
}

interface Location {
  pk: number
  name: string
  description: string
  parent: number | null
}

function unseededLocation(pk: string): Location {
  return { pk: Number(pk), name: `Location ${pk}`, description: '', parent: null }
}

/** The locations a list holds: the existing ones, the run's, and any unseeded one it made one in. */
async function locationsHeld(client: Client) {
  const held = new Map<string, Location>()
  for (const pk of EXISTING_LOCATIONS) {
    if (!(await locationDeleted(client, pk))) {
      held.set(pk, unseededLocation(pk))
    }
  }
  const made = await client.query("SELECT pk, body FROM fake_record WHERE family = 'location'")
  for (const { pk, body } of made.rows as { pk: string; body: Json }[]) {
    const parent = body.parent ? String(body.parent) : null
    held.set(String(pk), {
      pk: Number(pk),
      name: String(body.name),
      description: String(body.description ?? ''),
      parent: parent === null ? null : Number(parent),
    })
    const unseeded = parent && !held.has(parent) && !generated(parent, 'record')
    if (unseeded && !(await locationDeleted(client, parent))) {
      held.set(parent, unseededLocation(parent))
    }
  }
  return held
}

/** The names from the top level down (`pathstring`, joined by "/" in `location_list.json`). */
function locationPath(held: Map<string, Location>, location: Location): string[] {
  const parent = held.get(String(location.parent))
  return [...(parent ? locationPath(held, parent) : []), location.name]
}

function locationRow(held: Map<string, Location>, location: Location): Json {
  const path = locationPath(held, location)
  // The app's create never asks for a structural location.
  const placed = { level: path.length - 1, pathstring: path.join('/'), structural: false }
  return { ...LOCATIONSED, ...location, ...placed }
}

export async function locationList(turn: Turn): Promise<Answer> {
  const held = await locationsHeld(turn.client)
  const rows = [...held.values()].map((location) => locationRow(held, location))
  // `search_fields` of `StockLocationMixin` (stock/api.py), but for the tags no location here has.
  const fields = ['name', 'description', 'pathstring']
  return pageOf(turn, found(rows, fields, turn.query.get('search')).sort(byName))
}

/** `location_read.json`, whose fields are a list row's, or null for one InvenTree doesn't have. */
export async function locationRead(client: Client, pk: string): Promise<Json | null> {
  const held = await locationsHeld(client)
  const location = held.get(pk)
  if (!location && (generated(pk, 'record') || (await locationDeleted(client, pk)))) {
    return null
  }
  return locationRow(held, location ?? unseededLocation(pk))
}

export async function locationDetail({ client, pk }: Pick<Turn, 'client' | 'pk'>): Promise<Answer> {
  const body = await locationRead(client, pk)
  return body ? { status: 200, body } : notFoundAnswer('StockLocation')
}

/** `location_create.json`: a read's fields, and three that only a write's reply holds. */
export async function locationCreated(client: Client, pk: string): Promise<Json> {
  const path: Json[] = []
  let at: string | null = pk
  while (at !== null) {
    const place: Json = (await locationRead(client, at))!
    path.unshift({ pk: place.pk, name: place.name, icon: place.icon })
    at = place.parent === null ? null : String(place.parent)
  }
  return { ...(await locationRead(client, pk)), path, parameters: [], tags: [] }
}

function unseededCompany(pk: string): CompanyRow {
  const { name, ...roles } = unseededCatalogue('company', pk)
  return { description: '', email: '', image: null, ...roles, pk, name } as CompanyRow
}

/** The suppliers `/4` holds: the existing ones and the run's. */
async function companiesHeld(client: Client): Promise<CompanyRow[]> {
  const made = await client.query("SELECT pk, body FROM fake_record WHERE family = 'company'")
  const rows = (made.rows as { pk: string; body: Json }[]).map(({ pk, body }) => ({
    pk,
    name: String(body.name),
    description: String(body.description ?? ''),
    email: '',
    image: (body.image as string | undefined) ?? null,
    is_manufacturer: body.is_manufacturer === true,
    is_supplier: body.is_supplier === true,
  }))
  return [...EXISTING_SUPPLIERS.map(unseededCompany), ...rows]
}

function companyRow(row: CompanyRow): Json {
  return { ...COMPANY_LISTED, ...companyFields(row) }
}

/** `supplier_list*.json`. `/5` gives the companies it holds. */
export async function supplierList(turn: Turn, companies?: CompanyRow[]): Promise<Answer> {
  const held = companies ?? (await companiesHeld(turn.client))
  const rows = held.filter((row) => row.is_supplier).map(companyRow)
  // `search_fields` of `CompanyList` (company/api.py).
  const fields = ['name', 'description', 'website', 'tax_id']
  return pageOf(turn, found(rows, fields, turn.query.get('search')).sort(byName))
}

/** `company_read.json`, whose fields are a list row's, or `company_read_missing.json`. */
async function companyDetail({ client, pk }: Pick<Turn, 'client' | 'pk'>): Promise<Answer> {
  const row = (await companiesHeld(client)).find((company) => company.pk === pk)
  if (!row && generated(pk, 'record')) {
    return notFoundAnswer('Company')
  }
  return { status: 200, body: companyRow(row ?? unseededCompany(pk)) }
}

type PickerRequest = Pick<Turn, 'client' | 'request' | 'query' | 'fault'>

/** `/4`'s answer to a picker's read, or null for any other path. */
export async function pickerRead(path: string, asked: PickerRequest): Promise<Answer | null> {
  const [, model, pk] = /^\/api\/(stock\/location|company)\/(?:([1-9][0-9]*)\/)?$/.exec(path) ?? []
  if (!model) {
    return null
  }
  const location = model === 'stock/location'
  const listed = location ? LOCATIONS : SUPPLIERS
  if (!queryTaken(pk ? {} : listed, asked.query)) {
    return unmodelledAnswer('picker_read_query')
  }
  const unmapped = Boolean(pk) && !location && asked.fault === 'mapping_unavailable'
  if (asked.fault === 'read_unavailable' || unmapped) {
    return { status: 503, body: {} }
  }
  const turn: Turn = { ...asked, pk: pk ?? '', body: {}, image: null, requestId: '' }
  if (pk) {
    return location ? locationDetail(turn) : companyDetail(turn)
  }
  return location ? locationList(turn) : supplierList(turn)
}
