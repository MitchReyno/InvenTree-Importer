import {
  COMPANY_LISTED,
  COMPANY_SEARCHED,
  companyFields,
  pageOf,
  type CompanyRow,
} from './inventree-1.5.0-catalogue-fake.ts'
import { is, paged, text } from './inventree-1.5.0-front-door.ts'
import { byName, found } from './inventree-1.5.0-search.ts'
import {
  generated,
  locationDeleted,
  notFoundAnswer,
  recorded,
  without,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'

// The location, supplier and category pickers: the list each searches, and the location and company
// detail reads a typed PK and a saved default use.

/** The lists' queries (`listPath`, src/inventory/transport.ts). */
const SEARCHED = { ordering: is('name') }
export const LOCATIONS = paged(SEARCHED, { search: text })
export const CATEGORIES = paged(SEARCHED, { search: text })
export const SUPPLIERS = paged({ ...SEARCHED, is_supplier: is('true') }, { search: text })

/** `location_list.json`'s row, without the counts of its stock and sub-locations. */
const LOCATION_LISTED = without((recorded('location_list').results as Json[])[0]!, [
  'items',
  'sublocations',
])

/**
 * The unseeded records the lists hold, so a new mock has some to pick. The detail reads answer for
 * every PK below the generated range, which a list can't.
 */
const EXISTING_LOCATIONS = ['43', '48']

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

/** `supplier_list*.json`: the suppliers among these companies. */
export async function supplierList(turn: Turn, companies: CompanyRow[]): Promise<Answer> {
  const rows = companies
    .filter((row) => row.is_supplier)
    .map((row) => ({ ...COMPANY_LISTED, ...companyFields(row) }))
  return pageOf(turn, found(rows, COMPANY_SEARCHED, turn.query.get('search')).sort(byName))
}
