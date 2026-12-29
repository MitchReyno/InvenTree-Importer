import {
  categoryList,
  COMPANY_LISTED,
  COMPANY_SEARCHED,
  companyFields,
  pageOf,
  type CompanyRow,
} from './inventree-1.5.0-catalogue-fake.ts'
import { unseededCatalogue } from './unseeded-catalogue.ts'
import { is, paged, queryTaken, text } from './inventree-1.5.0-front-door.ts'
import { byName, found } from './inventree-1.5.0-search.ts'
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

// The location, supplier and category pickers: the list each searches, and the location and company
// detail reads a typed PK and a saved default use. `/4` and `/5` answer alike, except which
// companies InvenTree holds.

/** The lists' queries (`listPath`, src/inventory/transport.ts). */
const SEARCHED = { ordering: is('name') }
export const LOCATIONS = paged(SEARCHED, { search: text })
export const CATEGORIES = paged(SEARCHED, { search: text })
export const SUPPLIERS = paged({ ...SEARCHED, is_supplier: is('true') }, { search: text })
const NAMED_COMPANIES = paged({ ...SEARCHED, name: text })

/** `location_list.json`'s row, without the counts of its stock and sub-locations. */
const LOCATION_LISTED = without((recorded('location_list').results as Json[])[0]!, [
  'items',
  'sublocations',
])

/**
 * The unseeded records the lists hold, so a new mock has some to pick. The detail reads answer for
 * every PK below the generated range, which a list can't. A company's roles are its detail read's.
 */
const EXISTING_LOCATIONS = ['43', '48']
const EXISTING_SUPPLIERS = ['602', '603']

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
    if (parent && !held.has(parent) && !generated(parent, 'record')) {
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
  return { ...LOCATION_LISTED, ...location, ...placed }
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

/** As 1.5.0 answers a company; `/5`'s has 1.7.8's fields. */
const LISTED_IN_1_5 = without((recorded('company_list_by_name').results as Json[])[0]!, [
  'parts_supplied',
  'parts_manufactured',
])

function companyRow(row: CompanyRow): Json {
  return { ...LISTED_IN_1_5, ...companyFields(row) }
}

/** `supplier_list*.json`. `/5` gives the companies it holds. */
export async function supplierList(turn: Turn, companies?: CompanyRow[]): Promise<Answer> {
  const held = companies ?? (await companiesHeld(turn.client))
  const answered = (row: CompanyRow) =>
    companies ? { ...COMPANY_LISTED, ...companyFields(row) } : companyRow(row)
  const rows = held.filter((row) => row.is_supplier).map(answered)
  return pageOf(turn, found(rows, COMPANY_SEARCHED, turn.query.get('search')).sort(byName))
}

/** `company_list_by_name.json`: the companies of exactly this name, which preparation looks for. */
export async function companiesNamed(asked: PickerRequest): Promise<Answer> {
  const name = asked.query.get('name')
  if (!queryTaken(NAMED_COMPANIES, asked.query)) {
    return unmodelledAnswer('picker_read_query')
  }
  if (asked.fault === 'read_unavailable') {
    return { status: 503, body: {} }
  }
  const rows = (await companiesHeld(asked.client)).filter((row) => row.name === name)
  const turn: Turn = { ...asked, pk: '', body: {}, image: null, requestId: '' }
  return pageOf(turn, rows.map(companyRow).sort(byName))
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

async function categoryPicker(asked: PickerRequest): Promise<Answer> {
  if (!queryTaken(CATEGORIES, asked.query)) {
    return unmodelledAnswer('picker_read_query')
  }
  if (asked.fault === 'read_unavailable') {
    return { status: 503, body: {} }
  }
  return categoryList({ ...asked, pk: '', body: {}, image: null, requestId: '' })
}

/** `/4`'s answer to a picker's read, or null for any other path. */
export async function pickerRead(path: string, asked: PickerRequest): Promise<Answer | null> {
  if (path === '/api/part/category/') {
    return categoryPicker(asked)
  }
  const [, model, pk] = /^\/api\/(stock\/location|company)\/(?:([1-9][0-9]*)\/)?$/.exec(path) ?? []
  if (!model) {
    return null
  }
  if (model === 'company' && !pk && asked.query.has('name')) {
    return companiesNamed(asked)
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
